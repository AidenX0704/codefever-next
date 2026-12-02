package handlers

import (
	"context"
	"encoding/json"
	"fmt"
	"strconv"
	"strings"

	"codefever-next/backend/internal/contract"
	"codefever-next/backend/internal/httpapi"
	"codefever-next/backend/internal/importer"
)

// importSessionCreate 实现 POST /api/admin/importSessionCreate。
func (h *AdminHandler) importSessionCreate(ctx context.Context, req *httpapi.Request) (any, error) {
	if h.Importer == nil {
		return nil, contract.NewErrorWithExtra(contract.CodeEndpointNotFound, "数据导入模块未初始化")
	}
	id, err := h.Importer.CreateUploadSession()
	if err != nil {
		return nil, contract.NewErrorWithExtra(contract.CodeOperateFail, err.Error())
	}
	return map[string]any{"sessionId": id}, nil
}

type uploadBatchItem struct {
	RelPath string `json:"relPath"`
	Offset  int64  `json:"offset"`
}

// importUploadChunk 实现 POST /api/admin/importUploadChunk。
//
// 同时支持两种上传形态：
//  1. 批量小文件模式：传 `sessionId` + `meta`（JSON 数组 `[{"relPath","offset"}]`）+ `file_0`、`file_1`…；
//  2. 单文件分片模式：传 `sessionId` + `relPath` + `offset` + `file`（用于大 pack / ib_logfile0 分片）。
func (h *AdminHandler) importUploadChunk(ctx context.Context, req *httpapi.Request) (any, error) {
	if h.Importer == nil {
		return nil, contract.NewErrorWithExtra(contract.CodeEndpointNotFound, "数据导入模块未初始化")
	}
	p := req.Parsed
	sessionID := strings.TrimSpace(p.BodyString("sessionId"))
	if sessionID == "" {
		return nil, contract.NewErrorWithExtra(contract.CodeMissingParameter, "缺少 sessionId")
	}

	// 1. 批量模式
	if metaRaw := strings.TrimSpace(p.BodyString("meta")); metaRaw != "" {
		var items []uploadBatchItem
		if err := json.Unmarshal([]byte(metaRaw), &items); err != nil {
			return nil, contract.NewErrorWithExtra(contract.CodeMissingParameter, "批量上传元数据格式非法")
		}
		written := 0
		for i, item := range items {
			uf := p.File(fmt.Sprintf("file_%d", i))
			if uf == nil {
				return nil, contract.NewErrorWithExtra(contract.CodeMissingParameter, fmt.Sprintf("缺少分片文件 file_%d", i))
			}
			data, err := uf.ReadAll()
			if err != nil {
				return nil, contract.NewErrorWithExtra(contract.CodeOperateFail, "读取上传分片失败: "+err.Error())
			}
			if err := h.Importer.WriteChunk(sessionID, item.RelPath, item.Offset, data); err != nil {
				return nil, contract.NewErrorWithExtra(contract.CodeOperateFail, err.Error())
			}
			written += len(data)
		}
		return map[string]any{"files": len(items), "bytes": written}, nil
	}

	// 2. 单文件分片模式
	relPath := strings.TrimSpace(p.BodyString("relPath"))
	if relPath == "" {
		return nil, contract.NewErrorWithExtra(contract.CodeMissingParameter, "缺少 relPath")
	}
	offsetStr := strings.TrimSpace(p.BodyString("offset"))
	var offset int64
	if offsetStr != "" {
		v, err := strconv.ParseInt(offsetStr, 10, 64)
		if err != nil || v < 0 {
			return nil, contract.NewErrorWithExtra(contract.CodeMissingParameter, "offset 参数非法")
		}
		offset = v
	}
	uf := p.File("file")
	if uf == nil {
		return nil, contract.NewErrorWithExtra(contract.CodeMissingParameter, "缺少上传文件分片")
	}
	data, err := uf.ReadAll()
	if err != nil {
		return nil, contract.NewErrorWithExtra(contract.CodeOperateFail, "读取上传分片失败: "+err.Error())
	}
	if err := h.Importer.WriteChunk(sessionID, relPath, offset, data); err != nil {
		return nil, contract.NewErrorWithExtra(contract.CodeOperateFail, err.Error())
	}
	return map[string]any{"bytes": len(data)}, nil
}

// importScan 实现 POST /api/admin/importScan。
//
// 支持两种扫描入口：
//   - 传 `localPath`：直接扫描服务端可访问的旧版目录（免上传）；
//   - 传 `sessionId`（+ 可选 `gitSummary` JSON）：扫描浏览器上传的元数据会话。
func (h *AdminHandler) importScan(ctx context.Context, req *httpapi.Request) (any, error) {
	if h.Importer == nil {
		return nil, contract.NewErrorWithExtra(contract.CodeEndpointNotFound, "数据导入模块未初始化")
	}
	p := req.Parsed
	localPath := strings.TrimSpace(p.ParamString("localPath"))
	sessionID := strings.TrimSpace(p.ParamString("sessionId"))

	if localPath != "" {
		manifest, err := h.Importer.ScanLocal(ctx, localPath)
		if err != nil {
			return nil, contract.NewErrorWithExtra(contract.CodeOperateFail, err.Error())
		}
		return manifest, nil
	}

	if sessionID == "" {
		return nil, contract.NewErrorWithExtra(contract.CodeMissingParameter, "请提供 sessionId 或 localPath")
	}

	var summary *importer.ClientGitSummary
	if raw := strings.TrimSpace(p.ParamString("gitSummary")); raw != "" {
		var s importer.ClientGitSummary
		if err := json.Unmarshal([]byte(raw), &s); err != nil {
			return nil, contract.NewErrorWithExtra(contract.CodeMissingParameter, "gitSummary 格式非法")
		}
		summary = &s
	}

	manifest, err := h.Importer.ScanUpload(ctx, sessionID, summary)
	if err != nil {
		return nil, contract.NewErrorWithExtra(contract.CodeOperateFail, err.Error())
	}
	return manifest, nil
}

// importStart 实现 POST /api/admin/importStart。
func (h *AdminHandler) importStart(ctx context.Context, req *httpapi.Request) (any, error) {
	if h.Importer == nil {
		return nil, contract.NewErrorWithExtra(contract.CodeEndpointNotFound, "数据导入模块未初始化")
	}
	p := req.Parsed
	rawOpts := strings.TrimSpace(p.ParamString("options"))
	if rawOpts == "" {
		return nil, contract.NewErrorWithExtra(contract.CodeMissingParameter, "缺少导入选项 options")
	}
	var opts importer.ImportOptions
	if err := json.Unmarshal([]byte(rawOpts), &opts); err != nil {
		return nil, contract.NewErrorWithExtra(contract.CodeMissingParameter, "导入选项 JSON 解析失败")
	}
	if strings.TrimSpace(opts.SessionID) == "" {
		return nil, contract.NewErrorWithExtra(contract.CodeMissingParameter, "缺少 sessionId")
	}
	if len(opts.UserKeys) == 0 && len(opts.GroupKeys) == 0 && len(opts.RepoKeys) == 0 && !opts.IncludeAvatars {
		return nil, contract.NewErrorWithExtra(contract.CodeMissingParameter, "请至少勾选一项要导入的数据")
	}

	adminKey := ""
	if req.User != nil {
		adminKey = req.User.Key
	}
	snap, err := h.Importer.StartImport(adminKey, opts)
	if err != nil {
		return nil, contract.NewErrorWithExtra(contract.CodeOperateFail, err.Error())
	}
	return snap, nil
}

// importStatus 实现 GET /api/admin/importStatus。
func (h *AdminHandler) importStatus(ctx context.Context, req *httpapi.Request) (any, error) {
	if h.Importer == nil {
		return nil, contract.NewErrorWithExtra(contract.CodeEndpointNotFound, "数据导入模块未初始化")
	}
	jobID := strings.TrimSpace(req.Parsed.ParamString("jobId"))
	snap, ok := h.Importer.GetJobStatus(jobID)
	if !ok {
		return nil, nil
	}
	return snap, nil
}

// importCancel 实现 POST /api/admin/importCancel。
func (h *AdminHandler) importCancel(ctx context.Context, req *httpapi.Request) (any, error) {
	if h.Importer == nil {
		return nil, contract.NewErrorWithExtra(contract.CodeEndpointNotFound, "数据导入模块未初始化")
	}
	jobID := strings.TrimSpace(req.Parsed.ParamString("jobId"))
	sessionID := strings.TrimSpace(req.Parsed.ParamString("sessionId"))
	h.Importer.Cancel(jobID, sessionID)
	return map[string]any{"ok": true}, nil
}
