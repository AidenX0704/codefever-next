package importer

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"

	"codefever-next/backend/internal/authkeys"
	"codefever-next/backend/internal/domain"
	"codefever-next/backend/internal/gitsvc"
)

func safeTime(t, fallback time.Time) time.Time {
	if !t.IsZero() && t.Year() >= 1971 {
		return t
	}
	if !fallback.IsZero() && fallback.Year() >= 1971 {
		return fallback
	}
	return time.Now()
}

func makeKeySet(keys []string) map[string]bool {
	m := make(map[string]bool, len(keys))
	for _, k := range keys {
		if k != "" {
			m[k] = true
		}
	}
	return m
}

func (m *Manager) executeJob(
	ctx context.Context,
	job *importJob,
	sess *importSession,
	adminUserKey string,
	opts ImportOptions,
) {
	defer func() {
		// 上传模式的暂存目录在任务完成后自动清理，避免占用磁盘空间。
		if sess.sourceType == "upload" {
			_ = os.RemoveAll(sess.dir)
			m.mu.Lock()
			delete(m.sessions, sess.id)
			m.mu.Unlock()
		}
	}()

	failJob := func(err error) {
		state := "failed"
		if errors.Is(err, context.Canceled) {
			state = "canceled"
		}
		job.log("error", err.Error())
		job.update(func(s *ImportJobSnapshot) {
			s.State = state
			s.Phase = state
			s.Error = err.Error()
			s.FinishedAt = time.Now().Format("2006-01-02 15:04:05")
		})
	}

	if m.db == nil {
		failJob(errors.New("数据库连接未就绪"))
		return
	}

	job.log("info", fmt.Sprintf("开始导入任务（来源：%s，数据库解析：%s）", sess.sourceType, sess.data.DBSource))

	existing, err := m.loadExistingIndex(ctx)
	if err != nil {
		failJob(err)
		return
	}

	d := sess.data
	selectedUsers := makeKeySet(opts.UserKeys)
	selectedGroups := makeKeySet(opts.GroupKeys)
	selectedRepos := makeKeySet(opts.RepoKeys)

	// 若选中了仓库，自动确保其所属仓库组也纳入导入集合，避免产生悬空外键。
	for _, r := range d.Repositories {
		if r.Status == domain.CommonStatusNormal && r.Deleted == nil && selectedRepos[r.Key] {
			selectedGroups[r.GroupKey] = true
		}
	}

	userKeyMap := make(map[string]string)  // old u_key -> target u_key
	groupKeyMap := make(map[string]string) // old g_key -> target g_key
	repoKeyMap := make(map[string]string)  // old r_key -> target r_key
	mrKeyMap := make(map[string]string)    // old mr_key -> target mr_key

	// 预先为所有现存旧用户/组/仓库建立映射（即便未被勾选新增，关联关系也可复用现存记录）。
	for _, u := range d.Users {
		if ex, ok := existing.userByKey[u.Key]; ok {
			userKeyMap[u.Key] = ex
		} else if ex, ok := existing.userByEmail[strings.ToLower(strings.TrimSpace(u.Email))]; ok {
			userKeyMap[u.Key] = ex
		}
	}
	for _, g := range d.Groups {
		if ex, ok := existing.groupByKey[g.Key]; ok {
			groupKeyMap[g.Key] = ex
		} else if ex, ok := existing.groupByName[strings.ToLower(strings.TrimSpace(g.Name))]; ok {
			groupKeyMap[g.Key] = ex
		}
	}

	resolveUser := func(oldKey string) string {
		if mapped, ok := userKeyMap[oldKey]; ok && mapped != "" {
			return mapped
		}
		if _, ok := existing.userByKey[oldKey]; ok {
			return oldKey
		}
		return adminUserKey
	}

	// =========================================================================
	// 阶段 1：用户 + 提交邮箱 + SSH 公钥（5% -> 18%）
	// =========================================================================
	job.update(func(s *ImportJobSnapshot) {
		s.Phase = "users"
		s.Percent = 5
		s.CurrentItem = "正在导入用户账号…"
	})

	var targetUsers []OldUser
	for _, u := range d.Users {
		if u.Status == domain.CommonStatusNormal && selectedUsers[u.Key] {
			targetUsers = append(targetUsers, u)
		}
	}
	userStats := CategoryStats{Total: len(targetUsers)}
	for i, u := range targetUsers {
		if ctx.Err() != nil {
			failJob(ctx.Err())
			return
		}
		job.update(func(s *ImportJobSnapshot) {
			s.CurrentItem = fmt.Sprintf("用户 %s (%d/%d)", u.Email, i+1, len(targetUsers))
			if len(targetUsers) > 0 {
				s.Percent = 5 + (i+1)*10/len(targetUsers)
			}
		})

		emailKey := strings.ToLower(strings.TrimSpace(u.Email))
		if ex, ok := existing.userByKey[u.Key]; ok {
			userKeyMap[u.Key] = ex
			userStats.Skipped++
			job.log("info", fmt.Sprintf("跳过已存在用户（主键一致）：%s <%s>", u.Name, u.Email))
			continue
		}
		if ex, ok := existing.userByEmail[emailKey]; ok {
			userKeyMap[u.Key] = ex
			userStats.Skipped++
			job.log("info", fmt.Sprintf("跳过已存在用户（邮箱一致，关联将自动映射）：%s <%s>", u.Name, u.Email))
			continue
		}

		created := safeTime(u.Created, time.Now())
		updated := safeTime(u.Updated, created)
		regIP := u.RegisterIP
		if regIP == "" {
			regIP = "0.0.0.0"
		}
		_, err := m.db.ExecContext(ctx, `
			INSERT INTO cc_users
				(u_key, u_email, u_password, u_name, u_avatar, u_tel, u_calling_code,
				 u_team, u_role, u_location, u_notification_status, u_register_ip,
				 u_2fa, u_admin, u_created, u_updated, u_status)
			VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			u.Key, u.Email, u.Password, u.Name, u.Avatar, u.Tel, u.CallingCode,
			u.Team, u.Role, u.Location, u.NotificationStatus, regIP,
			u.TwoFA, u.Admin, created, updated, u.Status,
		)
		if err != nil {
			userStats.Failed++
			job.log("warn", fmt.Sprintf("导入用户 %s 失败：%v", u.Email, err))
			continue
		}
		existing.userByKey[u.Key] = u.Key
		existing.userByEmail[emailKey] = u.Key
		userKeyMap[u.Key] = u.Key
		userStats.Imported++
		job.log("info", fmt.Sprintf("已导入用户：%s <%s>", u.Name, u.Email))
	}
	job.update(func(s *ImportJobSnapshot) { s.Stats["users"] = userStats })

	// 导入提交邮箱（幂等）。
	for _, ce := range d.CommitEmails {
		if ce.Status != domain.CommonStatusNormal || ce.Deleted != nil {
			continue
		}
		targetU, ok := userKeyMap[ce.UserKey]
		if !ok {
			continue
		}
		if rowExists(ctx, m.db, `SELECT 1 FROM cc_commit_emails WHERE ce_key = ? OR (u_key = ? AND ce_email = ? AND ce_status = 1) LIMIT 1`, ce.Key, targetU, ce.Email) {
			continue
		}
		created := safeTime(ce.Created, time.Now())
		updated := safeTime(ce.Updated, created)
		_, _ = m.db.ExecContext(ctx, `
			INSERT INTO cc_commit_emails (ce_key, u_key, ce_email, ce_is_check, ce_created, ce_updated, ce_status)
			VALUES (?, ?, ?, ?, ?, ?, ?)`,
			ce.Key, targetU, ce.Email, ce.IsCheck, created, updated, ce.Status,
		)
	}

	// 导入 SSH 公钥并同步 authorized_keys。
	if opts.IncludeSSHKeys {
		sshStats := CategoryStats{}
		for _, sk := range d.SSHKeys {
			st := uint8(domain.CommonStatusNormal)
			if sk.Status != nil {
				st = *sk.Status
			}
			if st != domain.CommonStatusNormal || sk.Deleted != nil {
				continue
			}
			targetU, ok := userKeyMap[sk.UserKey]
			if !ok {
				continue
			}
			sshStats.Total++
			if rowExists(ctx, m.db, `SELECT 1 FROM cc_ssh_keys WHERE sk_key = ? OR sk_key_hash = ? LIMIT 1`, sk.Key, sk.KeyHash) {
				sshStats.Skipped++
				continue
			}
			created := safeTime(sk.Created, time.Now())
			updated := safeTime(sk.Updated, created)
			_, err := m.db.ExecContext(ctx, `
				INSERT INTO cc_ssh_keys (sk_key, u_key, sk_name, sk_key_type, sk_key_hash, sk_key_data, sk_created, sk_updated, sk_status)
				VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
				sk.Key, targetU, sk.Name, sk.KeyType, sk.KeyHash, sk.KeyData, created, updated, st,
			)
			if err != nil {
				sshStats.Failed++
				job.log("warn", fmt.Sprintf("导入 SSH 公钥 %s 失败：%v", sk.Name, err))
				continue
			}
			if m.authKeys != nil && authkeys.Supported() {
				if akErr := m.authKeys.Add(targetU, sk.KeyType, sk.KeyData, sk.Name); akErr != nil {
					job.log("warn", fmt.Sprintf("同步 SSH 公钥 %s 到 authorized_keys 失败：%v", sk.Name, akErr))
				}
			}
			sshStats.Imported++
		}
		job.update(func(s *ImportJobSnapshot) { s.Stats["sshKeys"] = sshStats })
	}

	// =========================================================================
	// 阶段 2：仓库组 + 组成员（18% -> 28%）
	// =========================================================================
	job.update(func(s *ImportJobSnapshot) {
		s.Phase = "groups"
		s.Percent = 18
		s.CurrentItem = "正在导入仓库组…"
	})

	var targetGroups []OldGroup
	for _, g := range d.Groups {
		if g.Status == domain.CommonStatusNormal && g.Deleted == nil && selectedGroups[g.Key] {
			targetGroups = append(targetGroups, g)
		}
	}
	groupStats := CategoryStats{Total: len(targetGroups)}
	for i, g := range targetGroups {
		if ctx.Err() != nil {
			failJob(ctx.Err())
			return
		}
		job.update(func(s *ImportJobSnapshot) {
			s.CurrentItem = fmt.Sprintf("仓库组 %s (%d/%d)", g.Name, i+1, len(targetGroups))
			if len(targetGroups) > 0 {
				s.Percent = 18 + (i+1)*8/len(targetGroups)
			}
		})

		nameKey := strings.ToLower(strings.TrimSpace(g.Name))
		if ex, ok := existing.groupByKey[g.Key]; ok {
			groupKeyMap[g.Key] = ex
			groupStats.Skipped++
			job.log("info", fmt.Sprintf("跳过已存在仓库组（主键一致）：%s", g.Name))
			continue
		}
		if ex, ok := existing.groupByName[nameKey]; ok {
			groupKeyMap[g.Key] = ex
			groupStats.Skipped++
			job.log("info", fmt.Sprintf("跳过已存在仓库组（名称一致，仓库将归入该组）：%s", g.Name))
			continue
		}

		ownerKey := resolveUser(g.UserKey)
		created := safeTime(g.Created, time.Now())
		updated := safeTime(g.Updated, created)
		_, err := m.db.ExecContext(ctx, `
			INSERT INTO cc_groups
				(g_key, u_key, g_type, g_display_name, g_name, g_description, g_avatar, g_created, g_updated, g_status)
			VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			g.Key, ownerKey, g.Type, g.DisplayName, g.Name, g.Description, g.Avatar, created, updated, g.Status,
		)
		if err != nil {
			groupStats.Failed++
			job.log("warn", fmt.Sprintf("导入仓库组 %s 失败：%v", g.Name, err))
			continue
		}
		existing.groupByKey[g.Key] = g.Key
		existing.groupByName[nameKey] = g.Key
		groupKeyMap[g.Key] = g.Key
		groupStats.Imported++
		job.log("info", fmt.Sprintf("已导入仓库组：%s（%s）", g.DisplayName, g.Name))
	}
	job.update(func(s *ImportJobSnapshot) { s.Stats["groups"] = groupStats })

	// 组成员。
	memberStats := CategoryStats{}
	if opts.IncludeMembers {
		for _, gm := range d.GroupMembers {
			if gm.Status != domain.CommonStatusNormal || gm.Deleted != nil {
				continue
			}
			targetG, okG := groupKeyMap[gm.GroupKey]
			targetU, okU := userKeyMap[gm.UserKey]
			if !okG || !okU {
				continue
			}
			memberStats.Total++
			if rowExists(ctx, m.db, `SELECT 1 FROM cc_group_members WHERE gm_key = ? OR (g_key = ? AND u_key = ? AND gm_status = 1) LIMIT 1`, gm.Key, targetG, targetU) {
				memberStats.Skipped++
				continue
			}
			created := safeTime(gm.Created, time.Now())
			updated := safeTime(gm.Updated, created)
			_, err := m.db.ExecContext(ctx, `
				INSERT INTO cc_group_members (gm_key, g_key, u_key, gm_role, gm_created, gm_updated, gm_status)
				VALUES (?, ?, ?, ?, ?, ?, ?)`,
				gm.Key, targetG, targetU, gm.Role, created, updated, gm.Status,
			)
			if err != nil {
				memberStats.Failed++
				job.log("warn", fmt.Sprintf("导入组成员 %s 失败：%v", gm.Key, err))
				continue
			}
			memberStats.Imported++
		}
	}

	// =========================================================================
	// 阶段 3：仓库元数据 + Git 裸仓库数据 + 仓库成员（28% -> 82%）
	// =========================================================================
	job.update(func(s *ImportJobSnapshot) {
		s.Phase = "repositories"
		s.Percent = 28
		s.CurrentItem = "正在导入代码仓库与 Git 数据…"
	})

	groupNameByKey := make(map[string]string, len(d.Groups))
	for _, g := range d.Groups {
		groupNameByKey[g.Key] = g.Name
	}

	var targetRepos []OldRepository
	for _, r := range d.Repositories {
		if r.Status == domain.CommonStatusNormal && r.Deleted == nil && selectedRepos[r.Key] {
			targetRepos = append(targetRepos, r)
		}
	}
	repoStats := CategoryStats{Total: len(targetRepos)}
	for i, r := range targetRepos {
		if ctx.Err() != nil {
			failJob(ctx.Err())
			return
		}
		gLabel := groupNameByKey[r.GroupKey]
		repoLabel := r.Name
		if gLabel != "" {
			repoLabel = gLabel + "/" + r.Name
		}
		job.update(func(s *ImportJobSnapshot) {
			s.CurrentItem = fmt.Sprintf("正在导入仓库 %s (%d/%d)", repoLabel, i+1, len(targetRepos))
			if len(targetRepos) > 0 {
				s.Percent = 28 + (i+1)*54/len(targetRepos)
			}
		})

		targetG, okG := groupKeyMap[r.GroupKey]
		if !okG {
			repoStats.Failed++
			job.log("warn", fmt.Sprintf("跳过仓库 %s：所属仓库组 %s 未导入且不存在", repoLabel, r.GroupKey))
			continue
		}

		slugKey := targetG + "/" + strings.ToLower(strings.TrimSpace(r.Name))
		if ex, ok := existing.repoByKey[r.Key]; ok {
			repoKeyMap[r.Key] = ex
			repoStats.Skipped++
			job.log("info", fmt.Sprintf("跳过已存在仓库（主键一致）：%s", repoLabel))
			continue
		}
		if ex, ok := existing.repoBySlug[slugKey]; ok {
			repoKeyMap[r.Key] = ex
			repoStats.Skipped++
			job.log("info", fmt.Sprintf("跳过已存在仓库（同名冲突）：%s", repoLabel))
			continue
		}

		// 先在事务外落地 Git 裸仓库（AGENTS §9：耗时文件/Git IO 绝不进事务）。
		if err := m.importBareGitRepo(ctx, sess.dir, r); err != nil {
			repoStats.Failed++
			job.log("error", fmt.Sprintf("仓库 %s 写入 Git 裸仓库失败：%v", repoLabel, err))
			continue
		}

		ownerKey := resolveUser(r.UserKey)
		created := safeTime(r.Created, time.Now())
		updated := safeTime(r.Updated, created)
		var forkKey *string
		if r.ForkRepoKey != nil && *r.ForkRepoKey != "" {
			if mapped, ok := repoKeyMap[*r.ForkRepoKey]; ok {
				forkKey = &mapped
			} else if _, ok := existing.repoByKey[*r.ForkRepoKey]; ok {
				fk := *r.ForkRepoKey
				forkKey = &fk
			}
		}

		_, err := m.db.ExecContext(ctx, `
			INSERT INTO cc_repositories
				(r_key, u_key, g_key, r_fork_r_key, r_display_name, r_name, r_path,
				 r_description, r_avatar, r_default_branch_name, r_created, r_updated, r_status)
			VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			r.Key, ownerKey, targetG, forkKey, r.DisplayName, r.Name, r.Path,
			r.Description, r.Avatar, r.DefaultBranchName, created, updated, r.Status,
		)
		if err != nil {
			repoStats.Failed++
			job.log("error", fmt.Sprintf("仓库 %s 写入数据库失败：%v", repoLabel, err))
			continue
		}
		existing.repoByKey[r.Key] = r.Key
		existing.repoBySlug[slugKey] = r.Key
		repoKeyMap[r.Key] = r.Key
		repoStats.Imported++
		job.log("info", fmt.Sprintf("已导入仓库：%s", repoLabel))
	}
	job.update(func(s *ImportJobSnapshot) { s.Stats["repositories"] = repoStats })

	// 仓库成员。
	if opts.IncludeMembers {
		for _, rm := range d.RepositoryMembers {
			if rm.Status != domain.CommonStatusNormal || rm.Deleted != nil {
				continue
			}
			targetR, okR := repoKeyMap[rm.RepoKey]
			targetU, okU := userKeyMap[rm.UserKey]
			if !okR || !okU {
				continue
			}
			memberStats.Total++
			if rowExists(ctx, m.db, `SELECT 1 FROM cc_repository_members WHERE rm_key = ? OR (r_key = ? AND u_key = ? AND rm_status = 1) LIMIT 1`, rm.Key, targetR, targetU) {
				memberStats.Skipped++
				continue
			}
			created := safeTime(rm.Created, time.Now())
			updated := safeTime(rm.Updated, created)
			_, err := m.db.ExecContext(ctx, `
				INSERT INTO cc_repository_members (rm_key, r_key, u_key, rm_role, rm_created, rm_updated, rm_status)
				VALUES (?, ?, ?, ?, ?, ?, ?)`,
				rm.Key, targetR, targetU, rm.Role, created, updated, rm.Status,
			)
			if err != nil {
				memberStats.Failed++
				continue
			}
			memberStats.Imported++
		}
		job.update(func(s *ImportJobSnapshot) { s.Stats["members"] = memberStats })
	}

	// =========================================================================
	// 阶段 4：保护分支 / Webhook / 合并请求 / 动态（82% -> 92%）
	// =========================================================================
	job.update(func(s *ImportJobSnapshot) {
		s.Phase = "extras"
		s.Percent = 82
		s.CurrentItem = "正在导入协作与配置数据…"
	})

	if opts.IncludeProtectedBranches {
		pbStats := CategoryStats{}
		for _, pb := range d.ProtectedBranches {
			if pb.Status != domain.CommonStatusNormal || pb.Deleted != nil {
				continue
			}
			targetR, okR := repoKeyMap[pb.RepoKey]
			if !okR {
				continue
			}
			pbStats.Total++
			if rowExists(ctx, m.db, `SELECT 1 FROM cc_proteced_branch_rules WHERE pbr_key = ? LIMIT 1`, pb.Key) {
				pbStats.Skipped++
				continue
			}
			created := safeTime(pb.Created, time.Now())
			updated := safeTime(pb.Updated, created)
			_, err := m.db.ExecContext(ctx, `
				INSERT INTO cc_proteced_branch_rules
					(pbr_key, r_key, pbr_rule, pbr_push_min_role_id, pbr_merge_min_role_id, pbr_created, pbr_updated, pbr_status)
				VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
				pb.Key, targetR, pb.Rule, pb.PushMinRoleID, pb.MergeMinRoleID, created, updated, pb.Status,
			)
			if err != nil {
				pbStats.Failed++
				continue
			}
			pbStats.Imported++
		}
		job.update(func(s *ImportJobSnapshot) { s.Stats["protectedBranches"] = pbStats })
	}

	if opts.IncludeWebhooks {
		whStats := CategoryStats{}
		for _, wh := range d.Webhooks {
			targetR, okR := repoKeyMap[wh.RepoKey]
			if !okR {
				continue
			}
			whStats.Total++
			if rowExists(ctx, m.db, `SELECT 1 FROM cc_repository_webhooks WHERE rw_key = ? LIMIT 1`, wh.Key) {
				whStats.Skipped++
				continue
			}
			created := safeTime(wh.Created, time.Now())
			updated := safeTime(wh.Updated, created)
			_, err := m.db.ExecContext(ctx, `
				INSERT INTO cc_repository_webhooks
					(rw_key, r_key, u_key, rw_url, rw_secret, rw_events, rw_active, rw_created, rw_updated)
				VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
				wh.Key, targetR, resolveUser(wh.UserKey), wh.URL, wh.Secret, wh.Events, wh.Active, created, updated,
			)
			if err != nil {
				whStats.Failed++
				continue
			}
			whStats.Imported++
		}
		job.update(func(s *ImportJobSnapshot) { s.Stats["webhooks"] = whStats })
	}

	if opts.IncludeMergeRequests {
		mrStats := CategoryStats{}
		for _, mr := range d.MergeRequests {
			if mr.Status != domain.CommonStatusNormal || mr.Deleted != nil {
				continue
			}
			srcR, okS := repoKeyMap[mr.SourceRepoKey]
			dstR, okT := repoKeyMap[mr.TargetRepoKey]
			if !okS || !okT {
				continue
			}
			mrStats.Total++
			if rowExists(ctx, m.db, `SELECT 1 FROM cc_merge_requests WHERE mr_key = ? LIMIT 1`, mr.Key) {
				mrKeyMap[mr.Key] = mr.Key
				mrStats.Skipped++
				continue
			}
			var mergeU *string
			if mr.MergeUserKey != nil && *mr.MergeUserKey != "" {
				u := resolveUser(*mr.MergeUserKey)
				mergeU = &u
			}
			created := safeTime(mr.Created, time.Now())
			updated := safeTime(mr.Updated, created)
			_, err := m.db.ExecContext(ctx, `
				INSERT INTO cc_merge_requests
					(mr_key, u_key, mr_merge_u_key, mr_source_merged_hash, mr_source_r_key, mr_source_branch,
					 mr_target_merged_hash, mr_target_r_key, mr_target_branch, mr_start_hash,
					 mr_id, mr_title, mr_description, mr_proceed_status, mr_created, mr_updated, mr_status)
				VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
				mr.Key, resolveUser(mr.UserKey), mergeU, mr.SourceMergedHash, srcR, mr.SourceBranch,
				mr.TargetMergedHash, dstR, mr.TargetBranch, mr.StartHash,
				mr.MRID, mr.Title, mr.Description, mr.ProceedStatus, created, updated, mr.Status,
			)
			if err != nil {
				mrStats.Failed++
				job.log("warn", fmt.Sprintf("导入合并请求 #%d 失败：%v", mr.MRID, err))
				continue
			}
			if !mr.MergeTime.IsZero() && mr.MergeTime.Year() >= 1971 {
				_, _ = m.db.ExecContext(ctx, `UPDATE cc_merge_requests SET mr_merge_time = ? WHERE mr_key = ?`, mr.MergeTime, mr.Key)
			}
			if !mr.CloseTime.IsZero() && mr.CloseTime.Year() >= 1971 {
				_, _ = m.db.ExecContext(ctx, `UPDATE cc_merge_requests SET mr_close_time = ? WHERE mr_key = ?`, mr.CloseTime, mr.Key)
			}
			mrKeyMap[mr.Key] = mr.Key
			mrStats.Imported++
		}
		for _, mrr := range d.MergeRequestReviewers {
			if mrr.Status != domain.CommonStatusNormal || mrr.Deleted != nil {
				continue
			}
			targetMR, okMR := mrKeyMap[mrr.MRKey]
			targetU, okU := userKeyMap[mrr.UserKey]
			if !okMR || !okU {
				continue
			}
			if rowExists(ctx, m.db, `SELECT 1 FROM cc_merge_request_reviewers WHERE mrr_key = ? LIMIT 1`, mrr.Key) {
				continue
			}
			created := safeTime(mrr.Created, time.Now())
			updated := safeTime(mrr.Updated, created)
			_, _ = m.db.ExecContext(ctx, `
				INSERT INTO cc_merge_request_reviewers (mrr_key, mr_key, u_key, mrr_is_review, mrr_created, mrr_updated, mrr_status)
				VALUES (?, ?, ?, ?, ?, ?, ?)`,
				mrr.Key, targetMR, targetU, mrr.IsReview, created, updated, mrr.Status,
			)
		}
		job.update(func(s *ImportJobSnapshot) { s.Stats["mergeRequests"] = mrStats })
	}

	if opts.IncludeActivities {
		actStats := CategoryStats{}
		for _, a := range d.Activities {
			if a.Status != domain.CommonStatusNormal || a.Deleted != nil {
				continue
			}
			var relG, relR, relMR *string
			if a.RelativeGKey != nil && *a.RelativeGKey != "" {
				if mg, ok := groupKeyMap[*a.RelativeGKey]; ok {
					relG = &mg
				} else {
					continue
				}
			}
			if a.RelativeRKey != nil && *a.RelativeRKey != "" {
				if mr, ok := repoKeyMap[*a.RelativeRKey]; ok {
					relR = &mr
				} else {
					continue
				}
			}
			if a.RelativeMRKey != nil && *a.RelativeMRKey != "" {
				if mm, ok := mrKeyMap[*a.RelativeMRKey]; ok {
					relMR = &mm
				}
			}
			actStats.Total++
			if rowExists(ctx, m.db, `SELECT 1 FROM cc_activities WHERE a_key = ? LIMIT 1`, a.Key) {
				actStats.Skipped++
				continue
			}
			created := safeTime(a.Created, time.Now())
			updated := safeTime(a.Updated, created)
			_, err := m.db.ExecContext(ctx, `
				INSERT INTO cc_activities
					(a_key, a_type, u_key, a_relative_g_key, a_relative_r_key, a_relative_mr_key, a_data, a_created, a_updated, a_status)
				VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
				a.Key, a.Type, resolveUser(a.UserKey), relG, relR, relMR, a.Data, created, updated, a.Status,
			)
			if err != nil {
				actStats.Failed++
				continue
			}
			actStats.Imported++
		}
		job.update(func(s *ImportJobSnapshot) { s.Stats["activities"] = actStats })
	}

	// =========================================================================
	// 阶段 5：头像文件（92% -> 100%）
	// =========================================================================
	if opts.IncludeAvatars && m.disk != nil {
		job.update(func(s *ImportJobSnapshot) {
			s.Phase = "avatars"
			s.Percent = 92
			s.CurrentItem = "正在导入头像文件…"
		})
		avatarStats := m.importAvatars(ctx, sess.dir)
		job.update(func(s *ImportJobSnapshot) { s.Stats["avatars"] = avatarStats })
		job.log("info", fmt.Sprintf("头像处理完成：新增 %d，跳过 %d，失败 %d", avatarStats.Imported, avatarStats.Skipped, avatarStats.Failed))
	}

	job.log("info", fmt.Sprintf("导入全部完成：用户 +%d / 跳过 %d；仓库组 +%d / 跳过 %d；仓库 +%d / 跳过 %d（失败 %d）",
		userStats.Imported, userStats.Skipped,
		groupStats.Imported, groupStats.Skipped,
		repoStats.Imported, repoStats.Skipped, repoStats.Failed,
	))
	job.update(func(s *ImportJobSnapshot) {
		s.State = "done"
		s.Phase = "done"
		s.Percent = 100
		s.CurrentItem = "导入完成"
		s.FinishedAt = time.Now().Format("2006-01-02 15:04:05")
	})
}

func rowExists(ctx context.Context, db *sql.DB, query string, args ...any) bool {
	var one int
	err := db.QueryRowContext(ctx, query, args...).Scan(&one)
	return err == nil
}

// importBareGitRepo 将旧版裸仓库复制到当前 git-storage 并重建 hooks 软链与默认分支 HEAD。
func (m *Manager) importBareGitRepo(ctx context.Context, sourceRoot string, r OldRepository) error {
	if m.gitSvc == nil {
		return errors.New("Git 服务未就绪")
	}
	dstPath, err := m.gitSvc.RepoPath(r.Path)
	if err != nil {
		return err
	}
	// 目标目录已存在时不覆写，保留现有仓库数据。
	if fi, statErr := os.Stat(dstPath); statErr == nil && fi.IsDir() {
		return ensureRepoHooks(dstPath)
	}

	gitDir := strings.Trim(strings.TrimSpace(r.Path), "/")
	srcPath := filepath.Join(sourceRoot, "git-storage", gitDir)
	if fi, statErr := os.Stat(srcPath); statErr != nil || !fi.IsDir() {
		// 备份中无裸仓库目录时，按空裸仓库初始化，保证后续可正常访问与推送。
		return m.gitSvc.InitBare(ctx, r.Path)
	}

	if err := os.MkdirAll(dstPath, 0o777); err != nil {
		return fmt.Errorf("创建目标裸仓库目录失败: %w", err)
	}
	_ = os.Chmod(dstPath, 0o777)

	walkErr := filepath.WalkDir(srcPath, func(path string, d os.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if ctx.Err() != nil {
			return ctx.Err()
		}
		rel, err := filepath.Rel(srcPath, path)
		if err != nil || rel == "." {
			return err
		}
		// 跳过旧版 hooks（随后统一重建指向 ../../deploy/hooks 的软链）。
		if rel == "hooks" || strings.HasPrefix(rel, "hooks"+string(os.PathSeparator)) {
			if d.IsDir() {
				return filepath.SkipDir
			}
			return nil
		}
		// 跳过非法软链，防止跟随逃逸。
		if d.Type()&os.ModeSymlink != 0 {
			return nil
		}
		target := filepath.Join(dstPath, rel)
		if d.IsDir() {
			if err := os.MkdirAll(target, 0o777); err != nil {
				return err
			}
			_ = os.Chmod(target, 0o777)
			return nil
		}
		return copyFileAtomic(path, target, 0o666)
	})
	if walkErr != nil {
		_ = os.RemoveAll(dstPath)
		return walkErr
	}

	if err := ensureRepoHooks(dstPath); err != nil {
		return err
	}

	// 尽力把裸仓库 HEAD 对齐到默认分支（或 main / master / 首个真实分支）。
	preferred := ""
	if r.DefaultBranchName != nil {
		preferred = strings.TrimSpace(*r.DefaultBranchName)
	}
	_, _ = m.gitSvc.EnsureHEAD(ctx, r.Path, preferred)
	return nil
}

func ensureRepoHooks(repoDir string) error {
	hooksPath := filepath.Join(repoDir, "hooks")
	if _, err := os.Lstat(hooksPath); err == nil {
		if err := os.RemoveAll(hooksPath); err != nil {
			return fmt.Errorf("清理旧 hooks 失败: %w", err)
		}
	}
	if err := os.Symlink(gitsvc.HooksLinkTarget, hooksPath); err != nil {
		return fmt.Errorf("创建 hooks 软链失败: %w", err)
	}
	return nil
}

func (m *Manager) importAvatars(ctx context.Context, sourceRoot string) CategoryStats {
	stats := CategoryStats{}
	srcRoot := filepath.Join(sourceRoot, "file-storage", "avatar")
	dstRoot := m.disk.StoragePath("avatar")

	_ = filepath.WalkDir(srcRoot, func(path string, d os.DirEntry, err error) error {
		if err != nil || d.IsDir() || d.Type()&os.ModeSymlink != 0 {
			return nil
		}
		if ctx.Err() != nil {
			return ctx.Err()
		}
		if strings.HasPrefix(d.Name(), ".") {
			return nil
		}
		rel, err := filepath.Rel(srcRoot, path)
		if err != nil {
			return nil
		}
		stats.Total++
		dst := filepath.Join(dstRoot, rel)
		if _, statErr := os.Stat(dst); statErr == nil {
			stats.Skipped++
			return nil
		}
		if err := copyFileAtomic(path, dst, 0o644); err != nil {
			stats.Failed++
			return nil
		}
		stats.Imported++
		return nil
	})
	return stats
}
