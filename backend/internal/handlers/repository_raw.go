package handlers

import (
	"context"
	"errors"
	"net/http"
	"path"
	"strconv"
	"strings"

	"codefever-next/backend/internal/config"
	"codefever-next/backend/internal/contract"
	"codefever-next/backend/internal/domain"
	"codefever-next/backend/internal/gitsvc"
	"codefever-next/backend/internal/httpapi"
	"codefever-next/backend/internal/repo"
	"codefever-next/backend/internal/session"
)

// maxRawBlobBytes 限制 /api/repository/raw 单文件读取上限（20 MiB），
// 防止大二进制文件把进程内存打满。
const maxRawBlobBytes = 20 << 20

// RawHandler 实现 GET /api/repository/raw，按原始字节直出仓库文件（主要用于
// README / Markdown 内嵌的相对路径图片与媒体资源）。
//
// 采用与 ArchiveHandler 相同的 RegisterPattern 字面量路由，绕开 JSON 信封分发器，
// 同时保持相同的会话鉴权（匿名拒绝）与仓库读权限守卫。
type RawHandler struct {
	Cfg      *config.Config
	Sessions *session.Store
	Users    *repo.UserRepo
	Repos    *repo.RepositoryRepo
	Git      rawBlobGit
	Guard    *Guard
}

type rawBlobGit interface {
	RepoPath(rPath string) (string, error)
	ReadBlob(ctx context.Context, repoPath, rev, filePath string, maxBytes int64) ([]byte, error)
}

// NewRawHandler 创建原始文件直出处理器。
func NewRawHandler(
	cfg *config.Config,
	sessions *session.Store,
	users *repo.UserRepo,
	repos *repo.RepositoryRepo,
	git rawBlobGit,
	guard *Guard,
) *RawHandler {
	return &RawHandler{
		Cfg: cfg, Sessions: sessions, Users: users, Repos: repos, Git: git, Guard: guard,
	}
}

// Register 注册 GET /api/repository/raw 路由。
func (h *RawHandler) Register(s *httpapi.Server) {
	s.RegisterPattern("/api/repository/raw", h.raw)
}

// raw 处理 GET /api/repository/raw?repository=&rev=&path=。
func (h *RawHandler) raw(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		w.Header().Set("Allow", "GET, HEAD")
		http.Error(w, http.StatusText(http.StatusMethodNotAllowed), http.StatusMethodNotAllowed)
		return
	}

	ctx := r.Context()

	user, ok := sessionUser(ctx, r, h.Sessions, h.Users, h.Cfg.Env.Session.Name)
	if !ok {
		writeArchiveError(w, contract.NewError(contract.CodeInvalidCredential))
		return
	}

	rKey := strings.TrimSpace(r.URL.Query().Get("repository"))
	if rKey == "" {
		rKey = strings.TrimSpace(r.URL.Query().Get("repositoryId"))
	}
	rev := strings.TrimSpace(r.URL.Query().Get("rev"))
	if rev == "" {
		rev = strings.TrimSpace(r.URL.Query().Get("revision"))
	}
	filePath := strings.TrimSpace(r.URL.Query().Get("path"))
	if rKey == "" || rev == "" || filePath == "" {
		writeArchiveError(w, contract.NewError(contract.CodeMissingParameter))
		return
	}

	if err := h.Guard.RequireRepository(ctx, rKey, user.Key, domain.UACRepoRead); err != nil {
		writeArchiveError(w, err)
		return
	}
	repoInfo, err := h.Repos.Get(ctx, rKey)
	if err != nil {
		writeArchiveError(w, err)
		return
	}
	repoPath, err := h.Git.RepoPath(repoInfo.Path)
	if err != nil {
		writeArchiveError(w, err)
		return
	}

	data, err := h.Git.ReadBlob(ctx, repoPath, rev, filePath, maxRawBlobBytes)
	if err != nil {
		if errors.Is(err, gitsvc.ErrFileTooLarge) {
			http.Error(w, "file too large", http.StatusRequestEntityTooLarge)
			return
		}
		http.Error(w, http.StatusText(http.StatusNotFound), http.StatusNotFound)
		return
	}

	contentType := rawContentType(filePath, data)
	w.Header().Set("Content-Type", contentType)
	w.Header().Set("Content-Length", strconv.Itoa(len(data)))
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Cache-Control", "private, max-age=300")
	// 防止直接打开仓库中的 SVG / HTML / 脚本文件在同源下执行脚本。
	if contentType == "image/svg+xml" || strings.HasPrefix(contentType, "text/") {
		w.Header().Set("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; sandbox")
	}
	w.WriteHeader(http.StatusOK)
	if r.Method == http.MethodHead {
		return
	}
	_, _ = w.Write(data)
}

// rawContentType 根据扩展名与内容嗅探确定安全响应的 Content-Type。
//
// 明确拒绝直接下发 text/html 或 executable script MIME，统一收敛为 text/plain，
// 防止通过仓库文件构造同源存储型 XSS；SVG 保留 image/svg+xml 供 <img> 渲染，
// 并由调用方追加 CSP sandbox 隔离。
func rawContentType(filePath string, data []byte) string {
	switch strings.ToLower(path.Ext(filePath)) {
	case ".png":
		return "image/png"
	case ".jpg", ".jpeg":
		return "image/jpeg"
	case ".gif":
		return "image/gif"
	case ".webp":
		return "image/webp"
	case ".avif":
		return "image/avif"
	case ".bmp":
		return "image/bmp"
	case ".ico":
		return "image/x-icon"
	case ".svg":
		return "image/svg+xml"
	case ".mp4":
		return "video/mp4"
	case ".webm":
		return "video/webm"
	case ".ogv":
		return "video/ogg"
	case ".mp3":
		return "audio/mpeg"
	case ".wav":
		return "audio/wav"
	case ".ogg":
		return "audio/ogg"
	case ".pdf":
		return "application/pdf"
	case ".html", ".htm", ".xhtml", ".xml", ".js", ".mjs", ".cjs", ".css", ".md", ".markdown", ".txt", ".json", ".yaml", ".yml":
		return "text/plain; charset=utf-8"
	}

	detected := http.DetectContentType(data)
	lower := strings.ToLower(detected)
	if strings.HasPrefix(lower, "text/html") ||
		strings.HasPrefix(lower, "application/xhtml") ||
		strings.Contains(lower, "javascript") {
		return "text/plain; charset=utf-8"
	}
	return detected
}
