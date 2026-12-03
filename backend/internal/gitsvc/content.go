package gitsvc

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"os/exec"
	"strconv"
	"strings"
)

// ErrFileTooLarge 表示请求读取的 blob 超出允许上限。
var ErrFileTooLarge = errors.New("文件体积超过限制")

// ErrNotBlob 表示目标路径对应的 git 对象不是 blob（例如目录 tree）。
var ErrNotBlob = errors.New("目标不是文件")

// normalizeGitFilePath 清洗仓库内相对路径并拒绝路径穿越段。
func normalizeGitFilePath(path string) (string, error) {
	cleaned := strings.Trim(strings.TrimSpace(path), "/")
	if cleaned == "" {
		return "", fmt.Errorf("文件路径为空")
	}
	if strings.ContainsAny(cleaned, "\\\x00") {
		return "", fmt.Errorf("文件路径非法: %q", path)
	}
	parts := strings.Split(cleaned, "/")
	out := make([]string, 0, len(parts))
	for _, seg := range parts {
		if seg == "" || seg == "." {
			continue
		}
		if seg == ".." {
			return "", fmt.Errorf("文件路径包含越界段: %q", path)
		}
		out = append(out, seg)
	}
	if len(out) == 0 {
		return "", fmt.Errorf("文件路径为空")
	}
	return strings.Join(out, "/"), nil
}

// FileContent 读取仓库中某个版本下的文件内容。
//
// 对应 PHP 侧 repository_model 的"按 branch/SHA + 路径取文件"语义。
// PHP 原实现调用了一个**不存在的方法名**（geFilesByBranchOrSHA1Hash），
// 导致 /api/repository/fileContent 恒 500；这里用 git 的原生语法实现：
//
//	git cat-file blob <sha>:<path>
//
// sha 可以是 commit / tree / tag 等任意可解析到 tree 的对象，
// path 是相对仓库根的路径。
func (s *Service) FileContent(ctx context.Context, repoPath, sha, path string) (string, error) {
	cleaned := strings.TrimPrefix(strings.TrimSpace(path), "/")
	if cleaned == "" {
		return "", fmt.Errorf("文件路径为空")
	}
	if err := rejectOptionLike(sha); err != nil {
		return "", err
	}
	spec := sha + ":" + cleaned
	out, err := s.run(ctx, repoPath, "cat-file", "blob", spec)
	if err != nil {
		return "", fmt.Errorf("读取文件 %s 失败: %w", spec, err)
	}
	return out, nil
}

// ReadBlob 按原始字节读取仓库中某个版本下的文件（适用于图片/音视频等二进制资源）。
//
// 先校验对象类型为 blob 且体积不超过 maxBytes（maxBytes <= 0 时不限制），
// 再一次性读出原始字节，避免大文件撑爆进程内存或误把 tree 输出给浏览器。
func (s *Service) ReadBlob(ctx context.Context, repoPath, rev, path string, maxBytes int64) ([]byte, error) {
	cleaned, err := normalizeGitFilePath(path)
	if err != nil {
		return nil, err
	}
	rev = strings.TrimSpace(rev)
	if rev == "" {
		return nil, fmt.Errorf("修订号不能为空")
	}
	if err := rejectOptionLike(rev); err != nil {
		return nil, err
	}
	spec := rev + ":" + cleaned

	objType, err := s.run(ctx, repoPath, "cat-file", "-t", spec)
	if err != nil {
		return nil, fmt.Errorf("解析对象 %s 失败: %w", spec, err)
	}
	if strings.TrimSpace(objType) != "blob" {
		return nil, ErrNotBlob
	}

	if maxBytes > 0 {
		sizeOut, err := s.run(ctx, repoPath, "cat-file", "-s", spec)
		if err != nil {
			return nil, fmt.Errorf("读取文件大小 %s 失败: %w", spec, err)
		}
		size, err := strconv.ParseInt(strings.TrimSpace(sizeOut), 10, 64)
		if err != nil {
			return nil, fmt.Errorf("解析文件大小 %s 失败: %w", spec, err)
		}
		if size > maxBytes {
			return nil, ErrFileTooLarge
		}
	}

	ctx, cancel := commandContext(ctx)
	defer cancel()

	env, err := s.buildEnv()
	if err != nil {
		return nil, err
	}
	cmd := exec.CommandContext(ctx, s.binPath, "cat-file", "blob", spec)
	cmd.Dir = repoPath
	cmd.Env = env

	var stdout, stderr bytes.Buffer
	cmd.Stdout = &stdout
	cmd.Stderr = &stderr
	if err := cmd.Run(); err != nil {
		var ee *exec.ExitError
		if errors.As(err, &ee) {
			return nil, &ExitError{Code: ee.ExitCode(), Stderr: stderr.String()}
		}
		return nil, err
	}
	return stdout.Bytes(), nil
}
