package importer

import (
	"context"
	"os"
	"path/filepath"
	"testing"

	"codefever-next/backend/internal/gitsvc"
)

func TestSanitizeUploadRelPath(t *testing.T) {
	valid := []string{
		"db/ib_logfile0",
		"db/codefever_community/cc_users.ibd",
		"git-storage/abc123/HEAD",
		"file-storage/avatar/1/2/3/4/5/12345.png",
		"backup.sql",
	}
	for _, p := range valid {
		if _, err := sanitizeUploadRelPath(p); err != nil {
			t.Errorf("expected valid path %q, got error: %v", p, err)
		}
	}

	invalid := []string{
		"",
		"../etc/passwd",
		"db/../../etc/passwd",
		"logs/access.log",
		"env/env.yaml",
		"db/./cc_users.ibd",
	}
	for _, p := range invalid {
		if _, err := sanitizeUploadRelPath(p); err == nil {
			t.Errorf("expected invalid path %q to be rejected", p)
		}
	}
}

func TestUploadChunkAndScanSQL(t *testing.T) {
	mgr := NewManager(nil, nil, nil, nil)
	mgr.stagingRoot = t.TempDir()

	sid, err := mgr.CreateUploadSession()
	if err != nil {
		t.Fatalf("CreateUploadSession failed: %v", err)
	}

	sqlPart1 := "INSERT INTO `cc_users` VALUES ('u1','u1@example.com','p','User1',NULL,NULL,86,NULL,NULL,NULL,0,'0.0.0.0',NULL,0,'2025-05-01 10:00:00','2025-05-01 10:00:00',1);\n"
	sqlPart2 := "INSERT INTO `cc_groups` VALUES ('g1','u1',1,'G1','g1','desc',NULL,'2025-05-01 10:00:00','0000-00-00 00:00:00',NULL,1);\n" +
		"INSERT INTO `cc_repositories` VALUES ('r1','u1','g1',NULL,'Repo1','repo1','/r1dir','desc',NULL,'main','2025-05-01 10:00:00','0000-00-00 00:00:00',NULL,1);\n"

	if err := mgr.WriteChunk(sid, "backup.sql", 0, []byte(sqlPart1)); err != nil {
		t.Fatalf("WriteChunk part1 failed: %v", err)
	}
	if err := mgr.WriteChunk(sid, "backup.sql", int64(len(sqlPart1)), []byte(sqlPart2)); err != nil {
		t.Fatalf("WriteChunk part2 failed: %v", err)
	}

	manifest, err := mgr.ScanUpload(context.Background(), sid, &ClientGitSummary{
		GitDirs:     map[string]int64{"r1dir": 4096},
		AvatarCount: 2,
	})
	if err != nil {
		t.Fatalf("ScanUpload failed: %v", err)
	}
	if manifest.Counts.Users != 1 || manifest.Counts.Groups != 1 || manifest.Counts.Repositories != 1 {
		t.Fatalf("unexpected counts: %+v", manifest.Counts)
	}
	if !manifest.Repositories[0].HasGitData || manifest.Repositories[0].GitSizeBytes != 4096 {
		t.Fatalf("unexpected repo git metadata: %+v", manifest.Repositories[0])
	}
	if manifest.Counts.Avatars != 2 {
		t.Fatalf("expected 2 avatars, got %d", manifest.Counts.Avatars)
	}

	mgr.Cancel("", sid)
}

func TestImportBareGitRepoCopiesAndRebuildsHooks(t *testing.T) {
	srcRoot := t.TempDir()
	dstGitRoot := t.TempDir()

	// 准备模拟旧裸仓库（含旧 hooks 软链）
	oldRepoDir := filepath.Join(srcRoot, "git-storage", "deadbeef01")
	if err := os.MkdirAll(filepath.Join(oldRepoDir, "refs", "heads"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(oldRepoDir, "HEAD"), []byte("ref: refs/heads/main\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink("../../misc/hooks", filepath.Join(oldRepoDir, "hooks")); err != nil {
		t.Fatal(err)
	}

	gitSvc := gitsvc.NewService("git", dstGitRoot)
	defer gitSvc.Close()
	mgr := NewManager(nil, gitSvc, nil, nil)

	if err := mgr.importBareGitRepo(context.Background(), srcRoot, OldRepository{
		Key:  "deadbeef01",
		Path: "/deadbeef01",
	}); err != nil {
		t.Fatalf("importBareGitRepo failed: %v", err)
	}

	dstRepo := filepath.Join(dstGitRoot, "deadbeef01")
	if _, err := os.Stat(filepath.Join(dstRepo, "HEAD")); err != nil {
		t.Fatalf("expected HEAD to be copied: %v", err)
	}
	target, err := os.Readlink(filepath.Join(dstRepo, "hooks"))
	if err != nil {
		t.Fatalf("expected hooks symlink: %v", err)
	}
	if target != gitsvc.HooksLinkTarget {
		t.Fatalf("expected hooks -> %s, got %s", gitsvc.HooksLinkTarget, target)
	}
}
