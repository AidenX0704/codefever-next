package importer

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestParseSQLDump(t *testing.T) {
	dir := t.TempDir()
	sqlContent := `
-- Sample dump
INSERT INTO ` + "`cc_users`" + ` VALUES ('u1','alice@example.com','hash1','Alice',NULL,NULL,86,NULL,NULL,NULL,0,'127.0.0.1',NULL,1,'2025-01-02 03:04:05','2025-01-02 03:04:05',1);
INSERT INTO ` + "`cc_groups`" + ` VALUES ('g1','u1',1,'Team Alpha','alpha','desc text',NULL,'2025-01-02 03:04:05','0000-00-00 00:00:00',NULL,1);
INSERT INTO ` + "`cc_repositories`" + ` VALUES ('r1','u1','g1',NULL,'Repo One','repo-one','/r1dir','hello world',NULL,'main','2025-01-02 03:04:05','0000-00-00 00:00:00',NULL,1);
`
	if err := os.WriteFile(filepath.Join(dir, "backup.sql"), []byte(sqlContent), 0o600); err != nil {
		t.Fatal(err)
	}

	data, err := ParseBackupDir(dir)
	if err != nil {
		t.Fatalf("ParseBackupDir(sql) failed: %v", err)
	}
	if data.DBSource != "sql" {
		t.Fatalf("expected dbSource=sql, got %s", data.DBSource)
	}
	if len(data.Users) != 1 || data.Users[0].Email != "alice@example.com" || data.Users[0].Admin != 1 {
		t.Fatalf("unexpected users: %+v", data.Users)
	}
	if len(data.Groups) != 1 || data.Groups[0].Name != "alpha" {
		t.Fatalf("unexpected groups: %+v", data.Groups)
	}
	if len(data.Repositories) != 1 || data.Repositories[0].Path != "/r1dir" {
		t.Fatalf("unexpected repos: %+v", data.Repositories)
	}
}

func TestParseRealBackupIfPresent(t *testing.T) {
	dir := os.Getenv("CODEFEVER_OLD_BACKUP_DIR")
	if dir == "" {
		t.Skip("CODEFEVER_OLD_BACKUP_DIR 未设置，跳过实盘备份验证")
	}
	data, err := ParseBackupDir(dir)
	if err != nil {
		t.Fatalf("ParseBackupDir failed: %v", err)
	}
	t.Logf("DBSource=%s users=%d groups=%d groupMembers=%d repos=%d repoMembers=%d mrs=%d pbr=%d webhooks=%d sshKeys=%d activities=%d",
		data.DBSource, len(data.Users), len(data.Groups), len(data.GroupMembers),
		len(data.Repositories), len(data.RepositoryMembers), len(data.MergeRequests),
		len(data.ProtectedBranches), len(data.Webhooks), len(data.SSHKeys), len(data.Activities))

	if len(data.Users) == 0 || len(data.Groups) == 0 || len(data.Repositories) == 0 {
		t.Fatalf("expected non-empty users/groups/repos")
	}
	// Verify every decoded user has a plausible key, email, created time.
	for i, u := range data.Users {
		if len(u.Key) != 32 || !strings.Contains(u.Email, "@") || u.Created.IsZero() {
			t.Errorf("user[%d] decoded strangely: key=%q email=%q name=%q created=%v status=%d",
				i, u.Key, u.Email, u.Name, u.Created, u.Status)
		}
	}
	// Verify every decoded group has 32-char key and non-empty name.
	for i, g := range data.Groups {
		if len(g.Key) != 32 || g.Name == "" || g.Created.IsZero() {
			t.Errorf("group[%d] decoded strangely: key=%q name=%q display=%q created=%v status=%d",
				i, g.Key, g.Name, g.DisplayName, g.Created, g.Status)
		}
	}
	// Verify repos match git-storage dirs!
	gitDirs := map[string]bool{}
	if ents, err := os.ReadDir(filepath.Join(dir, "git-storage")); err == nil {
		for _, e := range ents {
			if e.IsDir() {
				gitDirs[e.Name()] = true
			}
		}
	}
	matchedGit := 0
	for i, r := range data.Repositories {
		if len(r.Key) != 32 || r.Name == "" || !strings.HasPrefix(r.Path, "/") {
			t.Errorf("repo[%d] decoded strangely: key=%q name=%q path=%q status=%d",
				i, r.Key, r.Name, r.Path, r.Status)
		}
		if gitDirs[strings.TrimPrefix(r.Path, "/")] {
			matchedGit++
		}
	}
	t.Logf("matched git-storage dirs: %d / %d", matchedGit, len(gitDirs))
	if matchedGit != len(gitDirs) {
		t.Errorf("expected all %d git-storage dirs to match cc_repositories, got %d", len(gitDirs), matchedGit)
	}
}
