// Package importer 实现从旧版 CodeFever（PHP + MariaDB/MySQL）数据目录向
// 当前 CodeFever Next 实例的扫描预览、分片上传与异步迁移导入能力。
//
// 数据源兼容三种形态：
//  1. 旧版 MariaDB 10.5+ 热备/容器卷（db/codefever_community/*.ibd + db/ib_logfile0 物理 redo 日志）；
//  2. 正常停库后的 InnoDB 独立表空间文件（db/codefever_community/cc_*.ibd）；
//  3. 逻辑导出 SQL 文件（*.sql 中的 INSERT INTO cc_* 语句）。
//
// 冲突策略遵循幂等非破坏原则：按主键 / 邮箱 / 组名 / 仓库路径去重，已存在记录自动跳过，
// 并将旧主键映射到现存目标主键，保证关联的成员、MR、动态不产生悬空引用。
package importer

import "time"

// BackupData 是从旧版备份解析出的完整元数据快照。
type BackupData struct {
	DBSource              string
	Users                 []OldUser
	CommitEmails          []OldCommitEmail
	SSHKeys               []OldSSHKey
	Groups                []OldGroup
	GroupMembers          []OldGroupMember
	Repositories          []OldRepository
	RepositoryMembers     []OldRepositoryMember
	ProtectedBranches     []OldProtectedBranch
	Webhooks              []OldWebhook
	MergeRequests         []OldMergeRequest
	MergeRequestReviewers []OldMergeRequestReviewer
	Activities            []OldActivity
}

// OldUser 对应旧版 cc_users 表。
type OldUser struct {
	Key                string
	Email              string
	Password           string
	Name               string
	Avatar             *string
	Tel                *string
	CallingCode        *int32
	Team               *string
	Role               *string
	Location           *string
	NotificationStatus uint32
	RegisterIP         string
	TwoFA              *string
	Admin              uint8
	Created            time.Time
	Updated            time.Time
	Status             int8
}

// OldCommitEmail 对应旧版 cc_commit_emails 表。
type OldCommitEmail struct {
	Key     string
	UserKey string
	Email   string
	IsCheck uint8
	Created time.Time
	Updated time.Time
	Deleted *time.Time
	Status  uint8
}

// OldSSHKey 对应旧版 cc_ssh_keys 表。
type OldSSHKey struct {
	Key     string
	UserKey string
	Name    string
	KeyType string
	KeyHash string
	KeyData string
	Created time.Time
	Updated time.Time
	Deleted *time.Time
	Status  *uint8
}

// OldGroup 对应旧版 cc_groups 表。
type OldGroup struct {
	Key         string
	UserKey     string
	Type        uint8
	DisplayName string
	Name        string
	Description string
	Avatar      *string
	Created     time.Time
	Updated     time.Time
	Deleted     *time.Time
	Status      uint8
}

// OldGroupMember 对应旧版 cc_group_members 表。
type OldGroupMember struct {
	Key      string
	GroupKey string
	UserKey  string
	Role     uint8
	Created  time.Time
	Updated  time.Time
	Deleted  *time.Time
	Status   uint8
}

// OldRepository 对应旧版 cc_repositories 表。
type OldRepository struct {
	Key               string
	UserKey           string
	GroupKey          string
	ForkRepoKey       *string
	DisplayName       string
	Name              string
	Path              string
	Description       string
	Avatar            *string
	DefaultBranchName *string
	Created           time.Time
	Updated           time.Time
	Deleted           *time.Time
	Status            uint8
}

// OldRepositoryMember 对应旧版 cc_repository_members 表。
type OldRepositoryMember struct {
	Key     string
	RepoKey string
	UserKey string
	Role    uint8
	Created time.Time
	Updated time.Time
	Deleted *time.Time
	Status  uint8
}

// OldProtectedBranch 对应旧版 cc_proteced_branch_rules 表。
type OldProtectedBranch struct {
	Key            string
	RepoKey        string
	Rule           string
	PushMinRoleID  int8
	MergeMinRoleID int8
	Created        time.Time
	Updated        time.Time
	Deleted        *time.Time
	Status         int8
}

// OldWebhook 对应旧版 cc_repository_webhooks 表。
type OldWebhook struct {
	Key     string
	RepoKey string
	UserKey string
	URL     string
	Secret  string
	Events  string
	Active  int8
	Created time.Time
	Updated time.Time
}

// OldMergeRequest 对应旧版 cc_merge_requests 表。
type OldMergeRequest struct {
	Key              string
	UserKey          string
	MergeUserKey     *string
	SourceMergedHash *string
	SourceRepoKey    string
	SourceBranch     string
	TargetMergedHash *string
	TargetRepoKey    string
	TargetBranch     string
	StartHash        string
	MRID             uint32
	Title            string
	Description      *string
	ProceedStatus    int8
	Created          time.Time
	MergeTime        time.Time
	CloseTime        time.Time
	Updated          time.Time
	Deleted          *time.Time
	Status           uint8
}

// OldMergeRequestReviewer 对应旧版 cc_merge_request_reviewers 表。
type OldMergeRequestReviewer struct {
	Key      string
	MRKey    string
	UserKey  string
	IsReview uint8
	Created  time.Time
	Updated  time.Time
	Deleted  *time.Time
	Status   int8
}

// OldActivity 对应旧版 cc_activities 表。
type OldActivity struct {
	Key           string
	Type          int32
	UserKey       string
	RelativeGKey  *string
	RelativeRKey  *string
	RelativeMRKey *string
	Data          *string
	Created       time.Time
	Updated       time.Time
	Deleted       *time.Time
	Status        uint8
}

// ClientGitSummary 由浏览器端扫描文件夹时随元数据一并上报的本地 git-storage / avatar 摘要，
// 避免在「预览阶段」就上传数百 MB 的 Git 裸仓库数据。
type ClientGitSummary struct {
	// GitDirs 键为 git-storage 下的一级目录名（即 r_path 去掉前导斜杠），值为该目录总字节数。
	GitDirs map[string]int64 `json:"gitDirs"`
	// AvatarCount 是本地 file-storage/avatar 下的文件总数。
	AvatarCount int `json:"avatarCount"`
}

// ManifestUser 是预览清单中的用户条目。
type ManifestUser struct {
	Key     string `json:"key"`
	Name    string `json:"name"`
	Email   string `json:"email"`
	Admin   bool   `json:"admin"`
	Exists  bool   `json:"exists"`
	Created int64  `json:"created"`
}

// ManifestGroup 是预览清单中的仓库组条目。
type ManifestGroup struct {
	Key         string `json:"key"`
	Name        string `json:"name"`
	DisplayName string `json:"displayName"`
	Type        uint8  `json:"type"`
	OwnerKey    string `json:"ownerKey"`
	OwnerName   string `json:"ownerName"`
	RepoCount   int    `json:"repoCount"`
	Exists      bool   `json:"exists"`
	Created     int64  `json:"created"`
}

// ManifestRepo 是预览清单中的仓库条目。
type ManifestRepo struct {
	Key           string `json:"key"`
	Name          string `json:"name"`
	DisplayName   string `json:"displayName"`
	GroupKey      string `json:"groupKey"`
	GroupName     string `json:"groupName"`
	OwnerKey      string `json:"ownerKey"`
	OwnerName     string `json:"ownerName"`
	GitDir        string `json:"gitDir"`
	DefaultBranch string `json:"defaultBranch"`
	HasGitData    bool   `json:"hasGitData"`
	GitSizeBytes  int64  `json:"gitSizeBytes"`
	Exists        bool   `json:"exists"`
	Created       int64  `json:"created"`
}

// ManifestCounts 汇总预览扫描到的各维度记录数。
type ManifestCounts struct {
	Users             int   `json:"users"`
	UsersExisting     int   `json:"usersExisting"`
	Groups            int   `json:"groups"`
	GroupsExisting    int   `json:"groupsExisting"`
	GroupMembers      int   `json:"groupMembers"`
	Repositories      int   `json:"repositories"`
	ReposExisting     int   `json:"reposExisting"`
	RepoMembers       int   `json:"repoMembers"`
	MergeRequests     int   `json:"mergeRequests"`
	ProtectedBranches int   `json:"protectedBranches"`
	Webhooks          int   `json:"webhooks"`
	SSHKeys           int   `json:"sshKeys"`
	CommitEmails      int   `json:"commitEmails"`
	Activities        int   `json:"activities"`
	Avatars           int   `json:"avatars"`
	GitTotalBytes     int64 `json:"gitTotalBytes"`
}

// ScanManifest 是扫描旧版数据目录后返回给管理前端的预览结果。
type ScanManifest struct {
	SessionID    string          `json:"sessionId"`
	SourceType   string          `json:"sourceType"` // "upload" | "local"
	DBSource     string          `json:"dbSource"`   // "innodb_redo" | "innodb_ibd" | "sql"
	Users        []ManifestUser  `json:"users"`
	Groups       []ManifestGroup `json:"groups"`
	Repositories []ManifestRepo  `json:"repositories"`
	Counts       ManifestCounts  `json:"counts"`
	Warnings     []string        `json:"warnings"`
}

// ImportOptions 是管理员在预览页勾选后的导入参数。
type ImportOptions struct {
	SessionID                string   `json:"sessionId"`
	UserKeys                 []string `json:"userKeys"`
	GroupKeys                []string `json:"groupKeys"`
	RepoKeys                 []string `json:"repoKeys"`
	IncludeMembers           bool     `json:"includeMembers"`
	IncludeMergeRequests     bool     `json:"includeMergeRequests"`
	IncludeProtectedBranches bool     `json:"includeProtectedBranches"`
	IncludeWebhooks          bool     `json:"includeWebhooks"`
	IncludeActivities        bool     `json:"includeActivities"`
	IncludeSSHKeys           bool     `json:"includeSSHKeys"`
	IncludeAvatars           bool     `json:"includeAvatars"`
}

// CategoryStats 记录单个数据类别的导入统计。
type CategoryStats struct {
	Total    int `json:"total"`
	Imported int `json:"imported"`
	Skipped  int `json:"skipped"`
	Failed   int `json:"failed"`
}

// JobLogEntry 是导入执行过程中的单条时间戳日志。
type JobLogEntry struct {
	Time    string `json:"time"`
	Level   string `json:"level"` // "info" | "warn" | "error"
	Message string `json:"message"`
}

// ImportJobSnapshot 是实时返回给前端的导入任务进度快照。
type ImportJobSnapshot struct {
	JobID       string                   `json:"jobId"`
	SessionID   string                   `json:"sessionId"`
	State       string                   `json:"state"`   // "running" | "done" | "failed" | "canceled"
	Phase       string                   `json:"phase"`   // "preparing" | "users" | "groups" | "repositories" | "extras" | "avatars" | "done" | "failed"
	Percent     int                      `json:"percent"` // 0..100
	CurrentItem string                   `json:"currentItem"`
	StartedAt   string                   `json:"startedAt"`
	FinishedAt  string                   `json:"finishedAt,omitempty"`
	Error       string                   `json:"error,omitempty"`
	Stats       map[string]CategoryStats `json:"stats"`
	Logs        []JobLogEntry            `json:"logs"`
}
