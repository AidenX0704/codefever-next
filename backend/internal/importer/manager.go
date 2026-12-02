package importer

import (
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"

	"codefever-next/backend/internal/authkeys"
	"codefever-next/backend/internal/domain"
	"codefever-next/backend/internal/gitsvc"
	"codefever-next/backend/internal/storage"
)

const (
	sessionTTL  = 2 * time.Hour
	maxLogLines = 300
)

type importSession struct {
	id          string
	sourceType  string // "upload" | "local"
	dir         string
	createdAt   time.Time
	lastActive  time.Time
	data        *BackupData
	gitSummary  map[string]int64
	avatarCount int
}

type importJob struct {
	mu       sync.RWMutex
	snapshot ImportJobSnapshot
	cancel   context.CancelFunc
}

func (j *importJob) getSnapshot() ImportJobSnapshot {
	j.mu.RLock()
	defer j.mu.RUnlock()
	cp := j.snapshot
	cp.Stats = make(map[string]CategoryStats, len(j.snapshot.Stats))
	for k, v := range j.snapshot.Stats {
		cp.Stats[k] = v
	}
	cp.Logs = append([]JobLogEntry(nil), j.snapshot.Logs...)
	return cp
}

func (j *importJob) update(fn func(*ImportJobSnapshot)) {
	j.mu.Lock()
	defer j.mu.Unlock()
	fn(&j.snapshot)
}

func (j *importJob) log(level, msg string) {
	j.mu.Lock()
	defer j.mu.Unlock()
	j.snapshot.Logs = append(j.snapshot.Logs, JobLogEntry{
		Time:    time.Now().Format("15:04:05"),
		Level:   level,
		Message: msg,
	})
	if len(j.snapshot.Logs) > maxLogLines {
		j.snapshot.Logs = j.snapshot.Logs[len(j.snapshot.Logs)-maxLogLines:]
	}
}

// Manager 管理旧版数据导入的暂存会话、目录扫描与异步导入任务。
type Manager struct {
	db          *sql.DB
	gitSvc      *gitsvc.Service
	disk        *storage.Disk
	authKeys    *authkeys.Writer
	stagingRoot string

	mu          sync.Mutex
	sessions    map[string]*importSession
	jobs        map[string]*importJob
	activeJobID string
	latestJobID string
}

// NewManager 创建导入管理器。
func NewManager(db *sql.DB, gitSvc *gitsvc.Service, disk *storage.Disk, ak *authkeys.Writer) *Manager {
	root := filepath.Join(os.TempDir(), "codefever-import")
	return &Manager{
		db:          db,
		gitSvc:      gitSvc,
		disk:        disk,
		authKeys:    ak,
		stagingRoot: root,
		sessions:    make(map[string]*importSession),
		jobs:        make(map[string]*importJob),
	}
}

func randomHexID() string {
	var b [12]byte
	_, _ = rand.Read(b[:])
	return hex.EncodeToString(b[:])
}

func isValidSessionID(id string) bool {
	if len(id) < 8 || len(id) > 64 {
		return false
	}
	for i := 0; i < len(id); i++ {
		c := id[i]
		if !((c >= '0' && c <= '9') || (c >= 'a' && c <= 'f')) {
			return false
		}
	}
	return true
}

// CreateUploadSession 创建一个用于浏览器分片上传的暂存目录会话。
func (m *Manager) CreateUploadSession() (string, error) {
	m.cleanupExpiredSessions()
	id := randomHexID()
	dir := filepath.Join(m.stagingRoot, id)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return "", fmt.Errorf("创建导入暂存目录失败: %w", err)
	}
	now := time.Now()
	m.mu.Lock()
	m.sessions[id] = &importSession{
		id:         id,
		sourceType: "upload",
		dir:        dir,
		createdAt:  now,
		lastActive: now,
		gitSummary: make(map[string]int64),
	}
	m.mu.Unlock()
	return id, nil
}

// sanitizeUploadRelPath 校验上传文件的相对路径，阻止路径穿越与非法目录写入。
func sanitizeUploadRelPath(rel string) (string, error) {
	rel = strings.ReplaceAll(strings.TrimSpace(rel), "\\", "/")
	rel = strings.TrimPrefix(rel, "/")
	if rel == "" {
		return "", errors.New("文件路径为空")
	}
	parts := strings.Split(rel, "/")
	for _, seg := range parts {
		if seg == "" || seg == "." || seg == ".." {
			return "", fmt.Errorf("非法文件路径: %q", rel)
		}
	}
	top := parts[0]
	allowed := top == "db" || top == "git-storage" || top == "file-storage" ||
		top == "codefever_community" || strings.HasSuffix(strings.ToLower(rel), ".sql")
	if !allowed {
		return "", fmt.Errorf("不支持的备份路径前缀: %q", top)
	}
	return filepath.Join(parts...), nil
}

// WriteChunk 把浏览器分片写入暂存会话的目标文件指定偏移处。
func (m *Manager) WriteChunk(sessionID, relPath string, offset int64, data []byte) error {
	if !isValidSessionID(sessionID) {
		return errors.New("无效的导入会话标识")
	}
	if offset < 0 {
		return errors.New("文件分片偏移非法")
	}
	cleanRel, err := sanitizeUploadRelPath(relPath)
	if err != nil {
		return err
	}

	m.mu.Lock()
	sess, ok := m.sessions[sessionID]
	if ok && sess.sourceType != "upload" {
		ok = false
	}
	if ok {
		sess.lastActive = time.Now()
	}
	m.mu.Unlock()
	if !ok {
		return errors.New("导入会话不存在或已过期，请重新选择目录")
	}

	target := filepath.Join(sess.dir, cleanRel)
	cleanBase := filepath.Clean(sess.dir) + string(os.PathSeparator)
	if !strings.HasPrefix(filepath.Clean(target), cleanBase) {
		return errors.New("目标路径越界")
	}
	if err := os.MkdirAll(filepath.Dir(target), 0o700); err != nil {
		return fmt.Errorf("创建暂存子目录失败: %w", err)
	}
	f, err := os.OpenFile(target, os.O_CREATE|os.O_WRONLY, 0o600)
	if err != nil {
		return fmt.Errorf("打开暂存文件失败: %w", err)
	}
	defer f.Close()
	if _, err := f.WriteAt(data, offset); err != nil {
		return fmt.Errorf("写入文件分片失败: %w", err)
	}
	return nil
}

// ScanUpload 扫描已上传元数据的暂存会话并生成预览清单。
func (m *Manager) ScanUpload(ctx context.Context, sessionID string, summary *ClientGitSummary) (*ScanManifest, error) {
	if !isValidSessionID(sessionID) {
		return nil, errors.New("无效的导入会话标识")
	}
	m.mu.Lock()
	sess, ok := m.sessions[sessionID]
	if ok {
		sess.lastActive = time.Now()
	}
	m.mu.Unlock()
	if !ok {
		return nil, errors.New("导入会话不存在或已过期，请重新选择目录")
	}

	data, err := ParseBackupDir(sess.dir)
	if err != nil {
		return nil, err
	}

	gitSizes := make(map[string]int64)
	avatarCount := 0
	if summary != nil {
		for k, v := range summary.GitDirs {
			gitSizes[k] = v
		}
		avatarCount = summary.AvatarCount
	} else {
		gitSizes, avatarCount = scanLocalAssets(sess.dir)
	}

	m.mu.Lock()
	sess.data = data
	sess.gitSummary = gitSizes
	sess.avatarCount = avatarCount
	m.mu.Unlock()

	return m.buildManifest(ctx, sess)
}

// ScanLocal 直接扫描服务端可访问的旧版备份目录（免上传）并创建会话与预览清单。
func (m *Manager) ScanLocal(ctx context.Context, localPath string) (*ScanManifest, error) {
	m.cleanupExpiredSessions()
	p := strings.TrimSpace(localPath)
	if p == "" {
		return nil, errors.New("请填写旧版数据目录路径")
	}
	abs, err := filepath.Abs(p)
	if err != nil {
		return nil, fmt.Errorf("路径解析失败: %w", err)
	}
	fi, err := os.Stat(abs)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return nil, fmt.Errorf("目录不存在: %s", abs)
		}
		return nil, fmt.Errorf("无法访问目录: %w", err)
	}
	if !fi.IsDir() {
		return nil, fmt.Errorf("指定路径不是目录: %s", abs)
	}

	data, err := ParseBackupDir(abs)
	if err != nil {
		return nil, err
	}
	gitSizes, avatarCount := scanLocalAssets(abs)

	id := randomHexID()
	now := time.Now()
	sess := &importSession{
		id:          id,
		sourceType:  "local",
		dir:         abs,
		createdAt:   now,
		lastActive:  now,
		data:        data,
		gitSummary:  gitSizes,
		avatarCount: avatarCount,
	}
	m.mu.Lock()
	m.sessions[id] = sess
	m.mu.Unlock()

	return m.buildManifest(ctx, sess)
}

// scanLocalAssets 统计本地目录的 git-storage 各仓库大小与 avatar 文件数。
func scanLocalAssets(rootDir string) (map[string]int64, int) {
	gitSizes := make(map[string]int64)
	gitRoot := filepath.Join(rootDir, "git-storage")
	if ents, err := os.ReadDir(gitRoot); err == nil {
		for _, ent := range ents {
			if !ent.IsDir() {
				continue
			}
			var total int64
			_ = filepath.WalkDir(filepath.Join(gitRoot, ent.Name()), func(path string, d os.DirEntry, err error) error {
				if err != nil || d.IsDir() || d.Type()&os.ModeSymlink != 0 {
					return nil
				}
				if info, infoErr := d.Info(); infoErr == nil {
					total += info.Size()
				}
				return nil
			})
			gitSizes[ent.Name()] = total
		}
	}

	avatarCount := 0
	avatarRoot := filepath.Join(rootDir, "file-storage", "avatar")
	_ = filepath.WalkDir(avatarRoot, func(path string, d os.DirEntry, err error) error {
		if err != nil || d.IsDir() || d.Type()&os.ModeSymlink != 0 {
			return nil
		}
		if strings.HasPrefix(d.Name(), ".") {
			return nil
		}
		avatarCount++
		return nil
	})
	return gitSizes, avatarCount
}

type existingIndex struct {
	userByKey   map[string]string // u_key -> u_key
	userByEmail map[string]string // lower(u_email) -> u_key
	groupByKey  map[string]string // g_key -> g_key
	groupByName map[string]string // lower(g_name) -> g_key
	repoByKey   map[string]string // r_key -> r_key
	repoBySlug  map[string]string // g_key + "/" + lower(r_name) -> r_key
}

func (m *Manager) loadExistingIndex(ctx context.Context) (*existingIndex, error) {
	idx := &existingIndex{
		userByKey:   make(map[string]string),
		userByEmail: make(map[string]string),
		groupByKey:  make(map[string]string),
		groupByName: make(map[string]string),
		repoByKey:   make(map[string]string),
		repoBySlug:  make(map[string]string),
	}
	if m.db == nil {
		return idx, nil
	}

	if rows, err := m.db.QueryContext(ctx, `SELECT u_key, u_email FROM cc_users`); err == nil {
		for rows.Next() {
			var k, email string
			if err := rows.Scan(&k, &email); err == nil {
				idx.userByKey[k] = k
				idx.userByEmail[strings.ToLower(strings.TrimSpace(email))] = k
			}
		}
		rows.Close()
	} else {
		return nil, fmt.Errorf("查询现存用户失败: %w", err)
	}

	if rows, err := m.db.QueryContext(ctx, `SELECT g_key, g_name FROM cc_groups WHERE g_status = ?`, domain.CommonStatusNormal); err == nil {
		for rows.Next() {
			var k, name string
			if err := rows.Scan(&k, &name); err == nil {
				idx.groupByKey[k] = k
				idx.groupByName[strings.ToLower(strings.TrimSpace(name))] = k
			}
		}
		rows.Close()
	} else {
		return nil, fmt.Errorf("查询现存仓库组失败: %w", err)
	}

	if rows, err := m.db.QueryContext(ctx, `SELECT r_key, g_key, r_name FROM cc_repositories WHERE r_status = ?`, domain.CommonStatusNormal); err == nil {
		for rows.Next() {
			var rk, gk, name string
			if err := rows.Scan(&rk, &gk, &name); err == nil {
				idx.repoByKey[rk] = rk
				idx.repoBySlug[gk+"/"+strings.ToLower(strings.TrimSpace(name))] = rk
			}
		}
		rows.Close()
	} else {
		return nil, fmt.Errorf("查询现存仓库失败: %w", err)
	}

	return idx, nil
}

func formatManifestTime(t time.Time) int64 {
	if t.IsZero() || t.Year() < 1971 {
		return 0
	}
	return t.Unix()
}

func (m *Manager) buildManifest(ctx context.Context, sess *importSession) (*ScanManifest, error) {
	existing, err := m.loadExistingIndex(ctx)
	if err != nil {
		return nil, err
	}
	d := sess.data

	userNameByKey := make(map[string]string, len(d.Users))
	var activeUsers []OldUser
	for _, u := range d.Users {
		if u.Status != domain.CommonStatusNormal {
			continue
		}
		activeUsers = append(activeUsers, u)
		userNameByKey[u.Key] = u.Name
	}

	groupNameByKey := make(map[string]string, len(d.Groups))
	groupTargetKey := make(map[string]string, len(d.Groups))
	repoCountByGroup := make(map[string]int)
	var activeGroups []OldGroup
	for _, g := range d.Groups {
		if g.Status != domain.CommonStatusNormal || g.Deleted != nil {
			continue
		}
		activeGroups = append(activeGroups, g)
		groupNameByKey[g.Key] = g.Name
		if _, ok := existing.groupByKey[g.Key]; ok {
			groupTargetKey[g.Key] = g.Key
		} else if exKey, ok := existing.groupByName[strings.ToLower(strings.TrimSpace(g.Name))]; ok {
			groupTargetKey[g.Key] = exKey
		} else {
			groupTargetKey[g.Key] = g.Key
		}
	}

	var activeRepos []OldRepository
	for _, r := range d.Repositories {
		if r.Status != domain.CommonStatusNormal || r.Deleted != nil {
			continue
		}
		activeRepos = append(activeRepos, r)
		repoCountByGroup[r.GroupKey]++
	}

	manifest := &ScanManifest{
		SessionID:    sess.id,
		SourceType:   sess.sourceType,
		DBSource:     d.DBSource,
		Users:        make([]ManifestUser, 0, len(activeUsers)),
		Groups:       make([]ManifestGroup, 0, len(activeGroups)),
		Repositories: make([]ManifestRepo, 0, len(activeRepos)),
		Warnings:     []string{},
	}

	for _, u := range activeUsers {
		_, keyHit := existing.userByKey[u.Key]
		_, emailHit := existing.userByEmail[strings.ToLower(strings.TrimSpace(u.Email))]
		exists := keyHit || emailHit
		if exists {
			manifest.Counts.UsersExisting++
		}
		manifest.Users = append(manifest.Users, ManifestUser{
			Key:     u.Key,
			Name:    u.Name,
			Email:   u.Email,
			Admin:   u.Admin == 1,
			Exists:  exists,
			Created: formatManifestTime(u.Created),
		})
	}
	sort.Slice(manifest.Users, func(i, j int) bool { return manifest.Users[i].Email < manifest.Users[j].Email })

	for _, g := range activeGroups {
		_, keyHit := existing.groupByKey[g.Key]
		_, nameHit := existing.groupByName[strings.ToLower(strings.TrimSpace(g.Name))]
		exists := keyHit || nameHit
		if exists {
			manifest.Counts.GroupsExisting++
		}
		manifest.Groups = append(manifest.Groups, ManifestGroup{
			Key:         g.Key,
			Name:        g.Name,
			DisplayName: g.DisplayName,
			Type:        g.Type,
			OwnerKey:    g.UserKey,
			OwnerName:   userNameByKey[g.UserKey],
			RepoCount:   repoCountByGroup[g.Key],
			Exists:      exists,
			Created:     formatManifestTime(g.Created),
		})
	}
	sort.Slice(manifest.Groups, func(i, j int) bool { return manifest.Groups[i].Name < manifest.Groups[j].Name })

	missingGitCount := 0
	for _, r := range activeRepos {
		gitDir := strings.Trim(strings.TrimSpace(r.Path), "/")
		sz, hasGit := sess.gitSummary[gitDir]
		if !hasGit {
			missingGitCount++
		} else {
			manifest.Counts.GitTotalBytes += sz
		}
		targetGK := groupTargetKey[r.GroupKey]
		_, keyHit := existing.repoByKey[r.Key]
		_, slugHit := existing.repoBySlug[targetGK+"/"+strings.ToLower(strings.TrimSpace(r.Name))]
		exists := keyHit || slugHit
		if exists {
			manifest.Counts.ReposExisting++
		}
		defBranch := ""
		if r.DefaultBranchName != nil {
			defBranch = *r.DefaultBranchName
		}
		manifest.Repositories = append(manifest.Repositories, ManifestRepo{
			Key:           r.Key,
			Name:          r.Name,
			DisplayName:   r.DisplayName,
			GroupKey:      r.GroupKey,
			GroupName:     groupNameByKey[r.GroupKey],
			OwnerKey:      r.UserKey,
			OwnerName:     userNameByKey[r.UserKey],
			GitDir:        gitDir,
			DefaultBranch: defBranch,
			HasGitData:    hasGit,
			GitSizeBytes:  sz,
			Exists:        exists,
			Created:       formatManifestTime(r.Created),
		})
	}
	sort.Slice(manifest.Repositories, func(i, j int) bool {
		if manifest.Repositories[i].GroupName != manifest.Repositories[j].GroupName {
			return manifest.Repositories[i].GroupName < manifest.Repositories[j].GroupName
		}
		return manifest.Repositories[i].Name < manifest.Repositories[j].Name
	})

	manifest.Counts.Users = len(manifest.Users)
	manifest.Counts.Groups = len(manifest.Groups)
	manifest.Counts.Repositories = len(manifest.Repositories)
	manifest.Counts.Avatars = sess.avatarCount

	for _, gm := range d.GroupMembers {
		if gm.Status == domain.CommonStatusNormal && gm.Deleted == nil {
			manifest.Counts.GroupMembers++
		}
	}
	for _, rm := range d.RepositoryMembers {
		if rm.Status == domain.CommonStatusNormal && rm.Deleted == nil {
			manifest.Counts.RepoMembers++
		}
	}
	for _, mr := range d.MergeRequests {
		if mr.Status == domain.CommonStatusNormal && mr.Deleted == nil {
			manifest.Counts.MergeRequests++
		}
	}
	for _, pb := range d.ProtectedBranches {
		if pb.Status == domain.CommonStatusNormal && pb.Deleted == nil {
			manifest.Counts.ProtectedBranches++
		}
	}
	manifest.Counts.Webhooks = len(d.Webhooks)
	for _, sk := range d.SSHKeys {
		if (sk.Status == nil || *sk.Status == domain.CommonStatusNormal) && sk.Deleted == nil {
			manifest.Counts.SSHKeys++
		}
	}
	for _, ce := range d.CommitEmails {
		if ce.Status == domain.CommonStatusNormal && ce.Deleted == nil {
			manifest.Counts.CommitEmails++
		}
	}
	for _, a := range d.Activities {
		if a.Status == domain.CommonStatusNormal && a.Deleted == nil {
			manifest.Counts.Activities++
		}
	}

	if missingGitCount > 0 {
		manifest.Warnings = append(manifest.Warnings,
			fmt.Sprintf("有 %d 个仓库在 git-storage 中未找到裸仓库目录，导入时将自动初始化为空裸仓库。", missingGitCount))
	}
	if d.DBSource == "innodb_redo" {
		manifest.Warnings = append(manifest.Warnings,
			"检测到旧版 MariaDB 热备数据，已通过 ib_logfile0 物理日志完成表数据恢复。")
	}

	return manifest, nil
}

// StartImport 启动后台异步导入任务并返回任务快照。
func (m *Manager) StartImport(adminUserKey string, opts ImportOptions) (*ImportJobSnapshot, error) {
	if !isValidSessionID(opts.SessionID) {
		return nil, errors.New("无效的导入会话标识")
	}

	m.mu.Lock()
	if m.activeJobID != "" {
		if active, ok := m.jobs[m.activeJobID]; ok && active.getSnapshot().State == "running" {
			m.mu.Unlock()
			return nil, errors.New("当前已有正在执行的导入任务，请等待完成或先取消")
		}
	}
	sess, ok := m.sessions[opts.SessionID]
	if !ok || sess.data == nil {
		m.mu.Unlock()
		return nil, errors.New("导入会话不存在或尚未完成扫描")
	}
	sess.lastActive = time.Now()

	jobID := randomHexID()
	jobCtx, cancel := context.WithCancel(context.Background())
	job := &importJob{
		cancel: cancel,
		snapshot: ImportJobSnapshot{
			JobID:       jobID,
			SessionID:   sess.id,
			State:       "running",
			Phase:       "preparing",
			Percent:     0,
			CurrentItem: "正在准备导入环境…",
			StartedAt:   time.Now().Format("2006-01-02 15:04:05"),
			Stats:       make(map[string]CategoryStats),
			Logs:        []JobLogEntry{},
		},
	}
	m.jobs[jobID] = job
	m.activeJobID = jobID
	m.latestJobID = jobID
	m.mu.Unlock()

	go m.executeJob(jobCtx, job, sess, adminUserKey, opts)

	snap := job.getSnapshot()
	return &snap, nil
}

// GetJobStatus 查询指定任务（为空时取最近一次任务）的实时进度快照。
func (m *Manager) GetJobStatus(jobID string) (*ImportJobSnapshot, bool) {
	m.mu.Lock()
	if jobID == "" {
		jobID = m.latestJobID
	}
	job, ok := m.jobs[jobID]
	m.mu.Unlock()
	if !ok {
		return nil, false
	}
	snap := job.getSnapshot()
	return &snap, true
}

// Cancel 取消正在运行的任务或清理暂存会话。
func (m *Manager) Cancel(jobID, sessionID string) {
	m.mu.Lock()
	if jobID != "" {
		if job, ok := m.jobs[jobID]; ok && job.cancel != nil {
			job.cancel()
		}
	} else if m.activeJobID != "" {
		if job, ok := m.jobs[m.activeJobID]; ok && job.cancel != nil {
			job.cancel()
		}
	}
	var removeDir string
	if sessionID != "" {
		if sess, ok := m.sessions[sessionID]; ok {
			if sess.sourceType == "upload" {
				removeDir = sess.dir
			}
			delete(m.sessions, sessionID)
		}
	}
	m.mu.Unlock()
	if removeDir != "" {
		_ = os.RemoveAll(removeDir)
	}
}

func (m *Manager) cleanupExpiredSessions() {
	cutoff := time.Now().Add(-sessionTTL)
	var dirs []string
	m.mu.Lock()
	for id, sess := range m.sessions {
		if sess.lastActive.Before(cutoff) {
			if sess.sourceType == "upload" {
				dirs = append(dirs, sess.dir)
			}
			delete(m.sessions, id)
		}
	}
	m.mu.Unlock()
	for _, d := range dirs {
		_ = os.RemoveAll(d)
	}
}

// copyFileAtomic 安全复制单个文件（不跟随软链接）。
func copyFileAtomic(src, dst string, mode os.FileMode) error {
	if err := os.MkdirAll(filepath.Dir(dst), 0o777); err != nil {
		return err
	}
	in, err := os.Open(src)
	if err != nil {
		return err
	}
	defer in.Close()

	out, err := os.OpenFile(dst, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, mode)
	if err != nil {
		return err
	}
	if _, err := io.Copy(out, in); err != nil {
		out.Close()
		_ = os.Remove(dst)
		return err
	}
	if err := out.Close(); err != nil {
		return err
	}
	_ = os.Chmod(dst, mode)
	return nil
}
