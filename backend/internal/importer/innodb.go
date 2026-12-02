package importer

import (
	"bytes"
	"encoding/binary"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"
)

const (
	innoPageSize      = 16384
	innoPageIndexType = 17855
	innoNewInfimum    = 99
	innoNewSupremum   = 112
	innoRecNewExtra   = 5
	innoRedoBlockSize = 512
	innoRedoDataStart = 2048
)

type pageKey struct {
	space uint32
	page  uint32
}

// ParseBackupDir 从旧版 CodeFever 数据目录解析元数据。
//
// 按以下优先级自动识别数据库来源：
//  1. InnoDB 数据目录（db/codefever_community/cc_*.ibd + 可选 MariaDB 10.5+ PHYS ib_logfile0）
//  2. 目录内的 SQL 导出文件（*.sql / db/*.sql）
func ParseBackupDir(rootDir string) (*BackupData, error) {
	dbDir := locateDBDir(rootDir)
	if dbDir != "" {
		data, err := parseInnoDBDir(dbDir)
		if err == nil {
			return data, nil
		}
		// 若 InnoDB 解析失败但目录存在 SQL 备份，则尝试回落到 SQL 解析。
		if sqlFile := locateSQLDump(rootDir); sqlFile != "" {
			if sqlData, sqlErr := parseSQLDumpFile(sqlFile); sqlErr == nil {
				return sqlData, nil
			}
		}
		return nil, err
	}

	if sqlFile := locateSQLDump(rootDir); sqlFile != "" {
		return parseSQLDumpFile(sqlFile)
	}

	return nil, errors.New("未在所选目录中找到旧版数据库文件（需要 db/codefever_community/*.ibd 或 .sql 备份）")
}

// locateDBDir 查找包含 codefever_community 子目录的 db 根目录。
func locateDBDir(rootDir string) string {
	candidates := []string{
		filepath.Join(rootDir, "db"),
		rootDir,
	}
	for _, dir := range candidates {
		ccDir := filepath.Join(dir, "codefever_community")
		if fi, err := os.Stat(ccDir); err == nil && fi.IsDir() {
			return dir
		}
	}
	// 仅上传了 ib_logfile0 的场景（浏览器最小化扫描）。
	for _, dir := range candidates {
		if fi, err := os.Stat(filepath.Join(dir, "ib_logfile0")); err == nil && !fi.IsDir() {
			return dir
		}
	}
	return ""
}

func locateSQLDump(rootDir string) string {
	patterns := []string{
		filepath.Join(rootDir, "*.sql"),
		filepath.Join(rootDir, "db", "*.sql"),
	}
	for _, pat := range patterns {
		matches, err := filepath.Glob(pat)
		if err == nil && len(matches) > 0 {
			sort.Strings(matches)
			return matches[0]
		}
	}
	return ""
}

func parseInnoDBDir(dbDir string) (*BackupData, error) {
	pages := make(map[pageKey][]byte)
	tableSpaces := make(map[string]uint32) // "cc_users.ibd" -> space_id

	// 1. 先加载磁盘上所有非空的 .ibd 文件（覆盖正常停库后的备份）。
	ccDir := filepath.Join(dbDir, "codefever_community")
	ibdLoaded := false
	if entries, err := os.ReadDir(ccDir); err == nil {
		for _, ent := range entries {
			if ent.IsDir() || !strings.HasSuffix(ent.Name(), ".ibd") || !strings.HasPrefix(ent.Name(), "cc_") {
				continue
			}
			raw, readErr := os.ReadFile(filepath.Join(ccDir, ent.Name()))
			if readErr != nil || len(raw) < innoPageSize {
				continue
			}
			if !hasNonZeroBytes(raw[:innoPageSize]) {
				continue
			}
			// FSP_HDR 页面偏移 34..38 保存当前表空间的 space_id。
			sp := binary.BigEndian.Uint32(raw[34:38])
			if sp == 0 {
				continue
			}
			tableSpaces[ent.Name()] = sp
			pageCount := len(raw) / innoPageSize
			for pg := 0; pg < pageCount; pg++ {
				chunk := make([]byte, innoPageSize)
				copy(chunk, raw[pg*innoPageSize:(pg+1)*innoPageSize])
				pages[pageKey{space: sp, page: uint32(pg)}] = chunk
			}
			ibdLoaded = true
		}
	}

	// 2. 若存在 MariaDB 10.5+ PHYS 格式的 ib_logfile0，在其上回放物理 redo 日志。
	dbSource := "innodb_ibd"
	redoPath := filepath.Join(dbDir, "ib_logfile0")
	if redoRaw, err := os.ReadFile(redoPath); err == nil && len(redoRaw) >= innoRedoDataStart+innoRedoBlockSize {
		if bytes.Equal(redoRaw[:4], []byte("PHYS")) {
			redoFiles, replayErr := replayMariaDBPhysRedo(redoRaw, pages)
			if replayErr != nil && !ibdLoaded {
				return nil, fmt.Errorf("解析 MariaDB redo 日志失败: %w", replayErr)
			}
			if replayErr == nil {
				for sp, fn := range redoFiles {
					// 同一张表在 ALTER TABLE 重建后会分配更大的 space_id，保留最新的一份。
					if strings.Contains(fn, "codefever_community/cc_") {
						base := filepath.Base(fn)
						if prev, ok := tableSpaces[base]; !ok || sp > prev {
							tableSpaces[base] = sp
						}
					}
				}
				dbSource = "innodb_redo"
			}
		}
	}

	if len(tableSpaces) == 0 {
		return nil, errors.New("未能从 InnoDB 数据目录中恢复任何 codefever_community 表（若为 MySQL 8.0 / 非 MariaDB 10.5+ 脏备，请先导出 .sql 备份文件）")
	}

	out := &BackupData{DBSource: dbSource}

	if sp, ok := tableSpaces["cc_users.ibd"]; ok {
		rows := readTableRows(pages, sp, schemaUsers)
		for _, r := range rows {
			out.Users = append(out.Users, decodeUserRow(r))
		}
	}
	if sp, ok := tableSpaces["cc_commit_emails.ibd"]; ok {
		rows := readTableRows(pages, sp, schemaCommitEmails)
		for _, r := range rows {
			out.CommitEmails = append(out.CommitEmails, decodeCommitEmailRow(r))
		}
	}
	if sp, ok := tableSpaces["cc_ssh_keys.ibd"]; ok {
		rows := readTableRows(pages, sp, schemaSSHKeys)
		for _, r := range rows {
			out.SSHKeys = append(out.SSHKeys, decodeSSHKeyRow(r))
		}
	}
	if sp, ok := tableSpaces["cc_groups.ibd"]; ok {
		rows := readTableRows(pages, sp, schemaGroups)
		for _, r := range rows {
			out.Groups = append(out.Groups, decodeGroupRow(r))
		}
	}
	if sp, ok := tableSpaces["cc_group_members.ibd"]; ok {
		rows := readTableRows(pages, sp, schemaGroupMembers)
		for _, r := range rows {
			out.GroupMembers = append(out.GroupMembers, decodeGroupMemberRow(r))
		}
	}
	if sp, ok := tableSpaces["cc_repositories.ibd"]; ok {
		rows := readTableRows(pages, sp, schemaRepositories)
		for _, r := range rows {
			out.Repositories = append(out.Repositories, decodeRepositoryRow(r))
		}
	}
	if sp, ok := tableSpaces["cc_repository_members.ibd"]; ok {
		rows := readTableRows(pages, sp, schemaRepositoryMembers)
		for _, r := range rows {
			out.RepositoryMembers = append(out.RepositoryMembers, decodeRepositoryMemberRow(r))
		}
	}
	if sp, ok := tableSpaces["cc_proteced_branch_rules.ibd"]; ok {
		rows := readTableRows(pages, sp, schemaProtectedBranches)
		for _, r := range rows {
			out.ProtectedBranches = append(out.ProtectedBranches, decodeProtectedBranchRow(r))
		}
	}
	if sp, ok := tableSpaces["cc_repository_webhooks.ibd"]; ok {
		rows := readTableRows(pages, sp, schemaWebhooks)
		for _, r := range rows {
			out.Webhooks = append(out.Webhooks, decodeWebhookRow(r))
		}
	}
	if sp, ok := tableSpaces["cc_merge_requests.ibd"]; ok {
		rows := readTableRows(pages, sp, schemaMergeRequests)
		for _, r := range rows {
			out.MergeRequests = append(out.MergeRequests, decodeMergeRequestRow(r))
		}
	}
	if sp, ok := tableSpaces["cc_merge_request_reviewers.ibd"]; ok {
		rows := readTableRows(pages, sp, schemaMergeRequestReviewers)
		for _, r := range rows {
			out.MergeRequestReviewers = append(out.MergeRequestReviewers, decodeMRReviewerRow(r))
		}
	}
	if sp, ok := tableSpaces["cc_activities.ibd"]; ok {
		rows := readTableRows(pages, sp, schemaActivities)
		for _, r := range rows {
			out.Activities = append(out.Activities, decodeActivityRow(r))
		}
	}

	return out, nil
}

func hasNonZeroBytes(b []byte) bool {
	for _, v := range b {
		if v != 0 {
			return true
		}
	}
	return false
}

// ---------------------------------------------------------------------------
// MariaDB 10.5+ PHYS 物理 redo 日志回放器
// ---------------------------------------------------------------------------

// readMariaDBVarint 解码 MariaDB 10.5+ 双射变长整数（mach_u32_read_much_compressed）。
func readMariaDBVarint(buf []byte, pos int) (uint32, int, bool) {
	if pos >= len(buf) {
		return 0, pos, false
	}
	b0 := buf[pos]
	switch {
	case b0 < 0x80:
		return uint32(b0), pos + 1, true
	case b0 < 0xc0:
		if pos+2 > len(buf) {
			return 0, pos, false
		}
		v := (uint32(b0&0x3f) << 8) | uint32(buf[pos+1])
		return v + 0x80, pos + 2, true
	case b0 < 0xe0:
		if pos+3 > len(buf) {
			return 0, pos, false
		}
		v := (uint32(b0&0x1f) << 16) | (uint32(buf[pos+1]) << 8) | uint32(buf[pos+2])
		return v + 0x4080, pos + 3, true
	case b0 < 0xf0:
		if pos+4 > len(buf) {
			return 0, pos, false
		}
		v := (uint32(b0&0x0f) << 24) | (uint32(buf[pos+1]) << 16) | (uint32(buf[pos+2]) << 8) | uint32(buf[pos+3])
		return v + 0x204080, pos + 4, true
	case b0 == 0xf0:
		if pos+5 > len(buf) {
			return 0, pos, false
		}
		v := binary.BigEndian.Uint32(buf[pos+1 : pos+5])
		return v + 0x10204080, pos + 5, true
	default:
		return 0, pos, false
	}
}

// replayMariaDBPhysRedo 从 ib_logfile0 提取 512 字节日志块流并回放到 pages 映射中。
func replayMariaDBPhysRedo(raw []byte, pages map[pageKey][]byte) (map[uint32]string, error) {
	stream := make([]byte, 0, 2*1024*1024)
	var lastBlkNo uint32
	hasLast := false
	for off := innoRedoDataStart; off+innoRedoBlockSize <= len(raw); off += innoRedoBlockSize {
		blk := raw[off : off+innoRedoBlockSize]
		blkNo := binary.BigEndian.Uint32(blk[0:4]) & 0x7fffffff
		dataLen := binary.BigEndian.Uint16(blk[4:6])
		if blkNo == 0 || dataLen == 0 {
			break
		}
		if hasLast && blkNo != lastBlkNo+1 {
			break
		}
		hasLast = true
		lastBlkNo = blkNo
		payloadEnd := int(dataLen)
		if payloadEnd > 508 {
			payloadEnd = 508
		}
		if payloadEnd > 12 {
			stream = append(stream, blk[12:payloadEnd]...)
		}
		if dataLen < innoRedoBlockSize {
			break
		}
	}
	if len(stream) == 0 {
		return nil, errors.New("ib_logfile0 中无有效日志块")
	}

	files := make(map[uint32]string)
	getPage := func(sp, pg uint32) []byte {
		k := pageKey{space: sp, page: pg}
		buf, ok := pages[k]
		if !ok {
			buf = make([]byte, innoPageSize)
			pages[k] = buf
		}
		return buf
	}

	pos := 0
	n := len(stream)
	hasPage := false
	var curSpace, curPage uint32
	var curOffset int

	for pos < n {
		b := stream[pos]
		if b == 0 {
			pos++
			hasPage = false
			curOffset = 0
			continue
		}
		pos++
		rlen := int(b & 0x0f)
		if rlen == 0 {
			p0 := pos
			extra, nextPos, ok := readMariaDBVarint(stream, pos)
			if !ok {
				break
			}
			pos = nextPos
			rlen = 15 + int(extra) - (pos - p0)
		}
		if rlen < 0 || pos+rlen > n {
			break
		}
		end := pos + rlen

		// mini-transaction 起始处 bit7=1 表示 FILE_* 记录。
		if !hasPage && (b&0x80) != 0 {
			op := b & 0xf0
			sp, p2, ok1 := readMariaDBVarint(stream, pos)
			_, p2, ok2 := readMariaDBVarint(stream, p2)
			if ok1 && ok2 && p2 <= end {
				payload := stream[p2:end]
				switch op {
				case 0x80, 0xb0: // FILE_CREATE / FILE_MODIFY
					files[sp] = string(payload)
				case 0xa0: // FILE_RENAME: old\0new
					parts := bytes.Split(payload, []byte{0})
					if len(parts) >= 2 {
						files[sp] = string(parts[1])
					}
				}
			}
			pos = end
			continue
		}

		op := b & 0x70
		if (b & 0x80) == 0 {
			if op == 0x70 { // OPTION
				pos = end
				continue
			}
			sp, p2, ok1 := readMariaDBVarint(stream, pos)
			pg, p2, ok2 := readMariaDBVarint(stream, p2)
			if !ok1 || !ok2 {
				break
			}
			curSpace = sp
			curPage = pg
			curOffset = 0
			hasPage = true
			pos = p2
		}

		// 系统表空间（space < 5）不涉及业务表，跳过以减少内存与回放耗时。
		if curSpace < 5 {
			pos = end
			continue
		}

		switch op {
		case 0x00: // FREE_PAGE
			delete(pages, pageKey{space: curSpace, page: curPage})
		case 0x10: // INIT_PAGE
			pages[pageKey{space: curSpace, page: curPage}] = make([]byte, innoPageSize)
			curOffset = 0
		case 0x20: // EXTENDED
			if pos < end {
				subtype := stream[pos]
				p2 := pos + 1
				buf := getPage(curSpace, curPage)
				switch subtype {
				case 1: // INIT_ROW_PAGE (compact/dynamic)
					initCompactIndexPage(buf)
					curOffset = 24
				case 6: // INSERT_HEAP_DYNAMIC
					shift, p3, ok := readMariaDBVarint(stream, p2)
					if ok && p3 <= end {
						applyInsertDynamic(buf, 0, innoNewInfimum+int(shift), stream[p3:end], true, 0)
					}
				case 7: // INSERT_REUSE_DYNAMIC
					prevShift, p3, ok1 := readMariaDBVarint(stream, p2)
					v2, p3, ok2 := readMariaDBVarint(stream, p3)
					if ok1 && ok2 && p3 <= end {
						freeRec := int(binary.BigEndian.Uint16(buf[44:46]))
						if freeRec >= innoRecNewExtra && freeRec < innoPageSize {
							nxtFree := getNextRec(buf, freeRec)
							binary.BigEndian.PutUint16(buf[44:46], uint16(nxtFree))
							oldHeapNo := binary.BigEndian.Uint16(buf[freeRec-4:freeRec-2]) >> 3
							delta := int(v2 >> 1)
							if (v2 & 1) != 0 {
								delta = -delta
							}
							applyInsertDynamic(buf, freeRec+delta, innoNewInfimum+int(prevShift), stream[p3:end], false, oldHeapNo)
						}
					}
				case 9: // DELETE_ROW_DYNAMIC
					prevShift, p3, ok1 := readMariaDBVarint(stream, p2)
					delExtra, p3, ok2 := readMariaDBVarint(stream, p3)
					delData, _, ok3 := readMariaDBVarint(stream, p3)
					if ok1 && ok2 && ok3 {
						applyDeleteDynamic(buf, innoNewInfimum+int(prevShift), int(delExtra), int(delData))
					}
				}
			}
		case 0x30: // WRITE
			delta, p2, ok := readMariaDBVarint(stream, pos)
			if ok && p2 <= end {
				curOffset += int(delta)
				d := stream[p2:end]
				if curOffset >= 0 && curOffset+len(d) <= innoPageSize {
					copy(getPage(curSpace, curPage)[curOffset:], d)
				}
				curOffset += len(d)
			}
		case 0x40: // MEMSET
			delta, p2, ok1 := readMariaDBVarint(stream, pos)
			mlen, p2, ok2 := readMariaDBVarint(stream, p2)
			if ok1 && ok2 && p2 < end {
				curOffset += int(delta)
				pat := stream[p2:end]
				nBytes := int(mlen)
				if curOffset >= 0 && curOffset+nBytes <= innoPageSize {
					buf := getPage(curSpace, curPage)
					for i := 0; i < nBytes; i++ {
						buf[curOffset+i] = pat[i%len(pat)]
					}
				}
				curOffset += nBytes
			}
		case 0x50: // MEMMOVE
			delta, p2, ok1 := readMariaDBVarint(stream, pos)
			mlen, p2, ok2 := readMariaDBVarint(stream, p2)
			sd, _, ok3 := readMariaDBVarint(stream, p2)
			if ok1 && ok2 && ok3 {
				curOffset += int(delta)
				nBytes := int(mlen)
				var src int
				if (sd & 1) != 0 {
					src = curOffset - int(sd>>1) - 1
				} else {
					src = curOffset + int(sd>>1)
				}
				if src >= 0 && src+nBytes <= innoPageSize && curOffset >= 0 && curOffset+nBytes <= innoPageSize {
					buf := getPage(curSpace, curPage)
					tmp := make([]byte, nBytes)
					copy(tmp, buf[src:src+nBytes])
					copy(buf[curOffset:curOffset+nBytes], tmp)
				}
				curOffset += nBytes
			}
		}

		pos = end
	}

	return files, nil
}

// initCompactIndexPage 按 InnoDB page_create_empty 语义初始化索引页记录区，
// 同时保留 FIL_HEADER（0..38）与 PAGE_INDEX_ID / BTR_SEG（66..94）。
func initCompactIndexPage(buf []byte) {
	binary.BigEndian.PutUint16(buf[24:26], innoPageIndexType)
	clear(buf[38:66])
	binary.BigEndian.PutUint16(buf[38:40], 2)      // PAGE_N_DIR_SLOTS
	binary.BigEndian.PutUint16(buf[40:42], 120)    // PAGE_HEAP_TOP
	binary.BigEndian.PutUint16(buf[42:44], 0x8002) // PAGE_N_HEAP (compact | 2)
	binary.BigEndian.PutUint16(buf[50:52], 5)      // PAGE_DIRECTION = NO_DIRECTION
	clear(buf[94 : innoPageSize-8])
	copy(buf[94:107], []byte{0x01, 0x00, 0x02, 0x00, 0x0d, 'i', 'n', 'f', 'i', 'm', 'u', 'm', 0x00})
	copy(buf[107:120], []byte{0x01, 0x00, 0x0b, 0x00, 0x00, 's', 'u', 'p', 'r', 'e', 'm', 'u', 'm'})
	binary.BigEndian.PutUint16(buf[innoPageSize-12:innoPageSize-10], innoNewSupremum)
	binary.BigEndian.PutUint16(buf[innoPageSize-10:innoPageSize-8], innoNewInfimum)
}

func getNextRec(buf []byte, rec int) int {
	if rec < 2 || rec >= innoPageSize {
		return 0
	}
	delta := int(int16(binary.BigEndian.Uint16(buf[rec-2 : rec])))
	if delta == 0 {
		return 0
	}
	return (rec + delta) & 0xffff
}

func setNextRec(buf []byte, rec, nxt int) {
	if rec < 2 || rec >= innoPageSize {
		return
	}
	if nxt == 0 {
		binary.BigEndian.PutUint16(buf[rec-2:rec], 0)
		return
	}
	binary.BigEndian.PutUint16(buf[rec-2:rec], uint16((nxt-rec)&0xffff))
}

func applyInsertDynamic(buf []byte, recOrigin, prevRec int, payload []byte, isHeap bool, heapNoOverride uint16) {
	ev, p, ok1 := readMariaDBVarint(payload, 0)
	copyExtra, p, ok2 := readMariaDBVarint(payload, p)
	copyData, p, ok3 := readMariaDBVarint(payload, p)
	if !ok1 || !ok2 || !ok3 || p > len(payload) {
		return
	}
	newExtra := int(ev >> 3)
	infoStatus := uint16(ev & 7)
	totalExtra := newExtra + int(copyExtra) + innoRecNewExtra
	if isHeap {
		heapTop := int(binary.BigEndian.Uint16(buf[40:42]))
		recOrigin = heapTop + totalExtra
	}
	body := payload[p:]
	if newExtra > len(body) {
		return
	}
	prevExtraStart := prevRec - innoRecNewExtra - int(copyExtra)
	if prevExtraStart < 0 || prevRec < innoRecNewExtra || prevRec+int(copyData) > innoPageSize {
		return
	}
	extraBytes := make([]byte, 0, newExtra+int(copyExtra))
	extraBytes = append(extraBytes, body[:newExtra]...)
	extraBytes = append(extraBytes, buf[prevExtraStart:prevRec-innoRecNewExtra]...)

	dataBytes := make([]byte, 0, int(copyData)+len(body)-newExtra)
	dataBytes = append(dataBytes, buf[prevRec:prevRec+int(copyData)]...)
	dataBytes = append(dataBytes, body[newExtra:]...)

	start := recOrigin - totalExtra
	if start < 0 || recOrigin+len(dataBytes) > innoPageSize {
		return
	}
	copy(buf[start:recOrigin-innoRecNewExtra], extraBytes)

	nHeap := binary.BigEndian.Uint16(buf[42:44]) & 0x7fff
	var heapNo uint16
	if isHeap {
		heapNo = nHeap
		binary.BigEndian.PutUint16(buf[42:44], (nHeap+1)|0x8000)
		binary.BigEndian.PutUint16(buf[40:42], uint16(recOrigin+len(dataBytes)))
	} else {
		heapNo = heapNoOverride
	}
	buf[recOrigin-5] = 0
	binary.BigEndian.PutUint16(buf[recOrigin-4:recOrigin-2], (heapNo<<3)|infoStatus)
	copy(buf[recOrigin:recOrigin+len(dataBytes)], dataBytes)

	nxt := getNextRec(buf, prevRec)
	setNextRec(buf, recOrigin, nxt)
	setNextRec(buf, prevRec, recOrigin)
	nRecs := binary.BigEndian.Uint16(buf[54:56])
	binary.BigEndian.PutUint16(buf[54:56], nRecs+1)
}

func applyDeleteDynamic(buf []byte, prevRec, delExtra, delData int) {
	delRec := getNextRec(buf, prevRec)
	if delRec < innoRecNewExtra || delRec >= innoPageSize {
		return
	}
	nxt := getNextRec(buf, delRec)
	setNextRec(buf, prevRec, nxt)

	heapTop := int(binary.BigEndian.Uint16(buf[40:42]))
	slotStart := delRec - (delExtra + innoRecNewExtra)
	slotEnd := delRec + delData
	if slotStart >= 120 && slotEnd == heapTop {
		binary.BigEndian.PutUint16(buf[40:42], uint16(slotStart))
		nHeap := binary.BigEndian.Uint16(buf[42:44]) & 0x7fff
		if nHeap > 2 {
			binary.BigEndian.PutUint16(buf[42:44], (nHeap-1)|0x8000)
		}
	} else {
		oldFree := int(binary.BigEndian.Uint16(buf[44:46]))
		setNextRec(buf, delRec, oldFree)
		binary.BigEndian.PutUint16(buf[44:46], uint16(delRec))
	}
	nRecs := binary.BigEndian.Uint16(buf[54:56])
	if nRecs > 0 {
		binary.BigEndian.PutUint16(buf[54:56], nRecs-1)
	}
}

// ---------------------------------------------------------------------------
// InnoDB Compact/Dynamic 聚簇索引叶子页行解码器
// ---------------------------------------------------------------------------

type innoColKind int

const (
	colVarBytes innoColKind = iota
	colUint8
	colInt8
	colUint32
	colInt32
	colTimestamp // 4 字节大端 Unix 秒
	colDatetime5 // MySQL 5.6+ 5 字节压缩日期时间
)

type innoColDef struct {
	name       string
	kind       innoColKind
	nullable   bool
	maxByteLen int // 仅 colVarBytes 使用：> 255 时支持 2 字节变长前缀与 off-page 指针
}

type decodedVal struct {
	isNull bool
	str    string
	u64    uint64
	i64    int64
	tm     time.Time
}

func readTableRows(pages map[pageKey][]byte, sp uint32, cols []innoColDef) [][]decodedVal {
	root, ok := pages[pageKey{space: sp, page: 3}]
	if !ok || len(root) < innoPageSize {
		return nil
	}
	if binary.BigEndian.Uint16(root[24:26]) != innoPageIndexType {
		return nil
	}
	clustIdxID := binary.BigEndian.Uint64(root[66:74])

	// 收集属于该聚簇索引的所有叶子页（PAGE_LEVEL == 0），按页号排序保证输出稳定。
	var leafPages []uint32
	for k, buf := range pages {
		if k.space != sp || k.page < 3 || len(buf) < innoPageSize {
			continue
		}
		if binary.BigEndian.Uint16(buf[24:26]) != innoPageIndexType {
			continue
		}
		if binary.BigEndian.Uint64(buf[66:74]) != clustIdxID {
			continue
		}
		if binary.BigEndian.Uint16(buf[64:66]) != 0 {
			continue
		}
		leafPages = append(leafPages, k.page)
	}
	sort.Slice(leafPages, func(i, j int) bool { return leafPages[i] < leafPages[j] })

	var rows [][]decodedVal
	for _, pg := range leafPages {
		buf := pages[pageKey{space: sp, page: pg}]
		cur := getNextRec(buf, innoNewInfimum)
		for steps := 0; cur != innoNewSupremum && cur != 0 && steps < 10000; steps++ {
			if cur < innoRecNewExtra || cur >= innoPageSize {
				break
			}
			infoBits := buf[cur-5] >> 4
			// bit 1 (0x20 >> 4 == 2) 表示 REC_INFO_DELETED_FLAG（已删除标记）。
			if (infoBits & 2) == 0 {
				if row, ok := decodeCompactRecord(pages, buf, cur, cols); ok {
					rows = append(rows, row)
				}
			}
			cur = getNextRec(buf, cur)
		}
	}
	return rows
}

func decodeCompactRecord(pages map[pageKey][]byte, buf []byte, recOrigin int, cols []innoColDef) ([]decodedVal, bool) {
	// 1. 解析 NULL 位图（位于 recOrigin - 5 之前）。
	nullableCount := 0
	for _, c := range cols {
		if c.nullable {
			nullableCount++
		}
	}
	nullBytes := (nullableCount + 7) / 8
	nullStart := recOrigin - innoRecNewExtra - nullBytes
	if nullStart < 0 {
		return nil, false
	}

	isNull := make([]bool, len(cols))
	nullIdx := 0
	for i, c := range cols {
		if !c.nullable {
			continue
		}
		byteIdx := nullBytes - 1 - (nullIdx / 8)
		bitIdx := uint(nullIdx % 8)
		if (buf[nullStart+byteIdx] & (1 << bitIdx)) != 0 {
			isNull[i] = true
		}
		nullIdx++
	}

	// 2. 反向读取所有非 NULL 变长列的长度前缀（紧挨 NULL 位图左侧）。
	varLen := make([]int, len(cols))
	isExternal := make([]bool, len(cols))
	lenPos := nullStart
	for i, c := range cols {
		if c.kind != colVarBytes || isNull[i] {
			continue
		}
		if lenPos <= 0 {
			return nil, false
		}
		lenPos--
		b0 := buf[lenPos]
		if c.maxByteLen > 255 && (b0&0x80) != 0 {
			if lenPos <= 0 {
				return nil, false
			}
			lenPos--
			b1 := buf[lenPos]
			if (b0 & 0x40) != 0 {
				isExternal[i] = true
				varLen[i] = (int(b0&0x3f) << 8) | int(b1)
			} else {
				varLen[i] = (int(b0&0x3f) << 8) | int(b1)
			}
		} else {
			varLen[i] = int(b0)
		}
	}

	// 3. 顺序读取列数据：col[0]（主键） → DB_TRX_ID(6B) + DB_ROLL_PTR(7B) → 其余列。
	out := make([]decodedVal, len(cols))
	pos := recOrigin
	for i, c := range cols {
		if i == 1 {
			// 跳过聚簇索引隐藏列：6 字节 DB_TRX_ID + 7 字节 DB_ROLL_PTR。
			pos += 13
		}
		if isNull[i] {
			out[i] = decodedVal{isNull: true}
			continue
		}
		switch c.kind {
		case colVarBytes:
			l := varLen[i]
			if pos+l > innoPageSize {
				return nil, false
			}
			if isExternal[i] && l >= 20 {
				localPart := buf[pos : pos+l-20]
				ptr := buf[pos+l-20 : pos+l]
				ext := readExternalBlob(pages, ptr)
				combined := make([]byte, 0, len(localPart)+len(ext))
				combined = append(combined, localPart...)
				combined = append(combined, ext...)
				out[i] = decodedVal{str: string(combined)}
			} else {
				out[i] = decodedVal{str: string(buf[pos : pos+l])}
			}
			pos += l
		case colUint8:
			if pos+1 > innoPageSize {
				return nil, false
			}
			out[i] = decodedVal{u64: uint64(buf[pos])}
			pos++
		case colInt8:
			if pos+1 > innoPageSize {
				return nil, false
			}
			// InnoDB 有符号整数最高位翻转存储。
			out[i] = decodedVal{i64: int64(int8(buf[pos] ^ 0x80))}
			pos++
		case colUint32:
			if pos+4 > innoPageSize {
				return nil, false
			}
			out[i] = decodedVal{u64: uint64(binary.BigEndian.Uint32(buf[pos : pos+4]))}
			pos += 4
		case colInt32:
			if pos+4 > innoPageSize {
				return nil, false
			}
			raw := binary.BigEndian.Uint32(buf[pos : pos+4])
			out[i] = decodedVal{i64: int64(int32(raw ^ 0x80000000))}
			pos += 4
		case colTimestamp:
			if pos+4 > innoPageSize {
				return nil, false
			}
			sec := binary.BigEndian.Uint32(buf[pos : pos+4])
			if sec > 0 {
				out[i] = decodedVal{tm: time.Unix(int64(sec), 0).In(time.Local)}
			}
			pos += 4
		case colDatetime5:
			if pos+5 > innoPageSize {
				return nil, false
			}
			out[i] = decodedVal{tm: decodeMySQLDatetime5(buf[pos : pos+5])}
			pos += 5
		}
	}
	return out, true
}

func readExternalBlob(pages map[pageKey][]byte, ptr []byte) []byte {
	if len(ptr) < 20 {
		return nil
	}
	sp := binary.BigEndian.Uint32(ptr[0:4])
	pg := binary.BigEndian.Uint32(ptr[4:8])
	off := binary.BigEndian.Uint32(ptr[8:12])
	totalLen := binary.BigEndian.Uint64(ptr[12:20]) & 0x3fffffff
	var out []byte
	for pg != 0xffffffff && pg != 0 && uint64(len(out)) < totalLen {
		buf, ok := pages[pageKey{space: sp, page: pg}]
		if !ok || len(buf) < innoPageSize {
			break
		}
		hdrOff := int(off)
		if hdrOff < 38 || hdrOff+8 > innoPageSize {
			hdrOff = 38
		}
		partLen := int(binary.BigEndian.Uint32(buf[hdrOff : hdrOff+4]))
		nextPg := binary.BigEndian.Uint32(buf[hdrOff+4 : hdrOff+8])
		start := hdrOff + 8
		if partLen <= 0 || start+partLen > innoPageSize {
			break
		}
		out = append(out, buf[start:start+partLen]...)
		pg = nextPg
		off = 38
	}
	return out
}

func decodeMySQLDatetime5(b []byte) time.Time {
	v := (uint64(b[0]) << 32) | (uint64(b[1]) << 24) | (uint64(b[2]) << 16) | (uint64(b[3]) << 8) | uint64(b[4])
	v ^= 0x8000000000
	if v == 0 {
		return time.Time{}
	}
	ym := (v >> 22) & 0x1ffff
	year := int(ym / 13)
	month := int(ym % 13)
	day := int((v >> 17) & 0x1f)
	hour := int((v >> 12) & 0x1f)
	minute := int((v >> 6) & 0x3f)
	second := int(v & 0x3f)
	if year == 0 || month == 0 || day == 0 {
		return time.Time{}
	}
	return time.Date(year, time.Month(month), day, hour, minute, second, 0, time.Local)
}

// ---------------------------------------------------------------------------
// 12 张旧版核心表结构定义（严格对齐 backend/deploy/sql/db_structure.sql）
// ---------------------------------------------------------------------------

var schemaUsers = []innoColDef{
	{"u_key", colVarBytes, false, 96},
	{"u_email", colVarBytes, false, 765},
	{"u_password", colVarBytes, false, 300},
	{"u_name", colVarBytes, false, 200},
	{"u_avatar", colVarBytes, true, 765},
	{"u_tel", colVarBytes, true, 150},
	{"u_calling_code", colInt32, true, 0},
	{"u_team", colVarBytes, true, 450},
	{"u_role", colVarBytes, true, 177},
	{"u_location", colVarBytes, true, 600},
	{"u_notification_status", colUint32, false, 0},
	{"u_register_ip", colVarBytes, false, 60},
	{"u_2fa", colVarBytes, true, 765},
	{"u_admin", colUint8, false, 0},
	{"u_created", colDatetime5, false, 0},
	{"u_updated", colDatetime5, false, 0},
	{"u_status", colInt8, false, 0},
}

var schemaCommitEmails = []innoColDef{
	{"ce_key", colVarBytes, false, 128},
	{"u_key", colVarBytes, false, 128},
	{"ce_email", colVarBytes, false, 1020},
	{"ce_is_check", colUint8, false, 0},
	{"ce_created", colTimestamp, false, 0},
	{"ce_updated", colTimestamp, false, 0},
	{"ce_deleted", colTimestamp, true, 0},
	{"ce_status", colUint8, false, 0},
}

var schemaSSHKeys = []innoColDef{
	{"sk_key", colVarBytes, false, 128},
	{"u_key", colVarBytes, false, 128},
	{"sk_name", colVarBytes, false, 1020},
	{"sk_key_type", colVarBytes, false, 128},
	{"sk_key_hash", colVarBytes, false, 128},
	{"sk_key_data", colVarBytes, false, 65535},
	{"sk_created", colTimestamp, false, 0},
	{"sk_updated", colTimestamp, false, 0},
	{"sk_deleted", colTimestamp, true, 0},
	{"sk_status", colUint8, true, 0},
}

var schemaGroups = []innoColDef{
	{"g_key", colVarBytes, false, 128},
	{"u_key", colVarBytes, false, 128},
	{"g_type", colUint8, false, 0},
	{"g_display_name", colVarBytes, false, 1020},
	{"g_name", colVarBytes, false, 1020},
	{"g_description", colVarBytes, false, 255},
	{"g_avatar", colVarBytes, true, 128},
	{"g_created", colTimestamp, false, 0},
	{"g_updated", colTimestamp, false, 0},
	{"g_deleted", colTimestamp, true, 0},
	{"g_status", colUint8, false, 0},
}

var schemaGroupMembers = []innoColDef{
	{"gm_key", colVarBytes, false, 128},
	{"g_key", colVarBytes, false, 128},
	{"u_key", colVarBytes, false, 128},
	{"gm_role", colUint8, false, 0},
	{"gm_created", colTimestamp, false, 0},
	{"gm_updated", colTimestamp, false, 0},
	{"gm_deleted", colTimestamp, true, 0},
	{"gm_status", colUint8, false, 0},
}

var schemaRepositories = []innoColDef{
	{"r_key", colVarBytes, false, 128},
	{"u_key", colVarBytes, false, 128},
	{"g_key", colVarBytes, false, 128},
	{"r_fork_r_key", colVarBytes, true, 128},
	{"r_display_name", colVarBytes, false, 1020},
	{"r_name", colVarBytes, false, 1020},
	{"r_path", colVarBytes, false, 400},
	{"r_description", colVarBytes, false, 255},
	{"r_avatar", colVarBytes, true, 128},
	{"r_default_branch_name", colVarBytes, true, 1020},
	{"r_created", colTimestamp, false, 0},
	{"r_updated", colTimestamp, false, 0},
	{"r_deleted", colTimestamp, true, 0},
	{"r_status", colUint8, false, 0},
}

var schemaRepositoryMembers = []innoColDef{
	{"rm_key", colVarBytes, false, 128},
	{"r_key", colVarBytes, false, 128},
	{"u_key", colVarBytes, false, 128},
	{"rm_role", colUint8, false, 0},
	{"rm_created", colTimestamp, false, 0},
	{"rm_updated", colTimestamp, false, 0},
	{"rm_deleted", colTimestamp, true, 0},
	{"rm_status", colUint8, false, 0},
}

var schemaProtectedBranches = []innoColDef{
	{"pbr_key", colVarBytes, false, 128},
	{"r_key", colVarBytes, false, 128},
	{"pbr_rule", colVarBytes, false, 1020},
	{"pbr_push_min_role_id", colInt8, false, 0},
	{"pbr_merge_min_role_id", colInt8, false, 0},
	{"pbr_created", colTimestamp, false, 0},
	{"pbr_updated", colTimestamp, false, 0},
	{"pbr_deleted", colTimestamp, true, 0},
	{"pbr_status", colInt8, false, 0},
}

var schemaWebhooks = []innoColDef{
	{"rw_key", colVarBytes, false, 128},
	{"r_key", colVarBytes, false, 128},
	{"u_key", colVarBytes, false, 128},
	{"rw_url", colVarBytes, false, 1020},
	{"rw_secret", colVarBytes, false, 1020},
	{"rw_events", colVarBytes, false, 65535},
	{"rw_active", colInt8, false, 0},
	{"rw_created", colTimestamp, false, 0},
	{"rw_updated", colTimestamp, false, 0},
}

var schemaMergeRequests = []innoColDef{
	{"mr_key", colVarBytes, false, 128},
	{"u_key", colVarBytes, false, 128},
	{"mr_merge_u_key", colVarBytes, true, 96},
	{"mr_source_merged_hash", colVarBytes, true, 160},
	{"mr_source_r_key", colVarBytes, false, 128},
	{"mr_source_branch", colVarBytes, false, 400},
	{"mr_target_merged_hash", colVarBytes, true, 160},
	{"mr_target_r_key", colVarBytes, false, 128},
	{"mr_target_branch", colVarBytes, false, 400},
	{"mr_start_hash", colVarBytes, false, 120},
	{"mr_id", colUint32, false, 0},
	{"mr_title", colVarBytes, false, 400},
	{"mr_description", colVarBytes, true, 65535},
	{"mr_proceed_status", colInt8, false, 0},
	{"mr_created", colTimestamp, false, 0},
	{"mr_merge_time", colTimestamp, false, 0},
	{"mr_close_time", colTimestamp, false, 0},
	{"mr_updated", colTimestamp, false, 0},
	{"mr_deleted", colTimestamp, true, 0},
	{"mr_status", colUint8, false, 0},
}

var schemaMergeRequestReviewers = []innoColDef{
	{"mrr_key", colVarBytes, false, 128},
	{"mr_key", colVarBytes, false, 128},
	{"u_key", colVarBytes, false, 128},
	{"mrr_is_review", colUint8, false, 0},
	{"mrr_created", colTimestamp, false, 0},
	{"mrr_updated", colTimestamp, false, 0},
	{"mrr_deleted", colTimestamp, true, 0},
	{"mrr_status", colInt8, false, 0},
}

var schemaActivities = []innoColDef{
	{"a_key", colVarBytes, false, 128},
	{"a_type", colInt32, false, 0},
	{"u_key", colVarBytes, false, 128},
	{"a_relative_g_key", colVarBytes, true, 128},
	{"a_relative_r_key", colVarBytes, true, 128},
	{"a_relative_mr_key", colVarBytes, true, 128},
	{"a_data", colVarBytes, true, 65535},
	{"a_created", colTimestamp, false, 0},
	{"a_updated", colTimestamp, false, 0},
	{"a_deleted", colTimestamp, true, 0},
	{"a_status", colUint8, false, 0},
}

func strPtr(v decodedVal) *string {
	if v.isNull {
		return nil
	}
	s := v.str
	return &s
}

func timePtr(v decodedVal) *time.Time {
	if v.isNull || v.tm.IsZero() {
		return nil
	}
	t := v.tm
	return &t
}

func decodeUserRow(r []decodedVal) OldUser {
	var cc *int32
	if !r[6].isNull {
		v := int32(r[6].i64)
		cc = &v
	}
	return OldUser{
		Key:                r[0].str,
		Email:              r[1].str,
		Password:           r[2].str,
		Name:               r[3].str,
		Avatar:             strPtr(r[4]),
		Tel:                strPtr(r[5]),
		CallingCode:        cc,
		Team:               strPtr(r[7]),
		Role:               strPtr(r[8]),
		Location:           strPtr(r[9]),
		NotificationStatus: uint32(r[10].u64),
		RegisterIP:         r[11].str,
		TwoFA:              strPtr(r[12]),
		Admin:              uint8(r[13].u64),
		Created:            r[14].tm,
		Updated:            r[15].tm,
		Status:             int8(r[16].i64),
	}
}

func decodeCommitEmailRow(r []decodedVal) OldCommitEmail {
	return OldCommitEmail{
		Key:     r[0].str,
		UserKey: r[1].str,
		Email:   r[2].str,
		IsCheck: uint8(r[3].u64),
		Created: r[4].tm,
		Updated: r[5].tm,
		Deleted: timePtr(r[6]),
		Status:  uint8(r[7].u64),
	}
}

func decodeSSHKeyRow(r []decodedVal) OldSSHKey {
	var st *uint8
	if !r[9].isNull {
		v := uint8(r[9].u64)
		st = &v
	}
	return OldSSHKey{
		Key:     r[0].str,
		UserKey: r[1].str,
		Name:    r[2].str,
		KeyType: r[3].str,
		KeyHash: r[4].str,
		KeyData: r[5].str,
		Created: r[6].tm,
		Updated: r[7].tm,
		Deleted: timePtr(r[8]),
		Status:  st,
	}
}

func decodeGroupRow(r []decodedVal) OldGroup {
	return OldGroup{
		Key:         r[0].str,
		UserKey:     r[1].str,
		Type:        uint8(r[2].u64),
		DisplayName: r[3].str,
		Name:        r[4].str,
		Description: r[5].str,
		Avatar:      strPtr(r[6]),
		Created:     r[7].tm,
		Updated:     r[8].tm,
		Deleted:     timePtr(r[9]),
		Status:      uint8(r[10].u64),
	}
}

func decodeGroupMemberRow(r []decodedVal) OldGroupMember {
	return OldGroupMember{
		Key:      r[0].str,
		GroupKey: r[1].str,
		UserKey:  r[2].str,
		Role:     uint8(r[3].u64),
		Created:  r[4].tm,
		Updated:  r[5].tm,
		Deleted:  timePtr(r[6]),
		Status:   uint8(r[7].u64),
	}
}

func decodeRepositoryRow(r []decodedVal) OldRepository {
	return OldRepository{
		Key:               r[0].str,
		UserKey:           r[1].str,
		GroupKey:          r[2].str,
		ForkRepoKey:       strPtr(r[3]),
		DisplayName:       r[4].str,
		Name:              r[5].str,
		Path:              r[6].str,
		Description:       r[7].str,
		Avatar:            strPtr(r[8]),
		DefaultBranchName: strPtr(r[9]),
		Created:           r[10].tm,
		Updated:           r[11].tm,
		Deleted:           timePtr(r[12]),
		Status:            uint8(r[13].u64),
	}
}

func decodeRepositoryMemberRow(r []decodedVal) OldRepositoryMember {
	return OldRepositoryMember{
		Key:     r[0].str,
		RepoKey: r[1].str,
		UserKey: r[2].str,
		Role:    uint8(r[3].u64),
		Created: r[4].tm,
		Updated: r[5].tm,
		Deleted: timePtr(r[6]),
		Status:  uint8(r[7].u64),
	}
}

func decodeProtectedBranchRow(r []decodedVal) OldProtectedBranch {
	return OldProtectedBranch{
		Key:            r[0].str,
		RepoKey:        r[1].str,
		Rule:           r[2].str,
		PushMinRoleID:  int8(r[3].i64),
		MergeMinRoleID: int8(r[4].i64),
		Created:        r[5].tm,
		Updated:        r[6].tm,
		Deleted:        timePtr(r[7]),
		Status:         int8(r[8].i64),
	}
}

func decodeWebhookRow(r []decodedVal) OldWebhook {
	return OldWebhook{
		Key:     r[0].str,
		RepoKey: r[1].str,
		UserKey: r[2].str,
		URL:     r[3].str,
		Secret:  r[4].str,
		Events:  r[5].str,
		Active:  int8(r[6].i64),
		Created: r[7].tm,
		Updated: r[8].tm,
	}
}

func decodeMergeRequestRow(r []decodedVal) OldMergeRequest {
	return OldMergeRequest{
		Key:              r[0].str,
		UserKey:          r[1].str,
		MergeUserKey:     strPtr(r[2]),
		SourceMergedHash: strPtr(r[3]),
		SourceRepoKey:    r[4].str,
		SourceBranch:     r[5].str,
		TargetMergedHash: strPtr(r[6]),
		TargetRepoKey:    r[7].str,
		TargetBranch:     r[8].str,
		StartHash:        r[9].str,
		MRID:             uint32(r[10].u64),
		Title:            r[11].str,
		Description:      strPtr(r[12]),
		ProceedStatus:    int8(r[13].i64),
		Created:          r[14].tm,
		MergeTime:        r[15].tm,
		CloseTime:        r[16].tm,
		Updated:          r[17].tm,
		Deleted:          timePtr(r[18]),
		Status:           uint8(r[19].u64),
	}
}

func decodeMRReviewerRow(r []decodedVal) OldMergeRequestReviewer {
	return OldMergeRequestReviewer{
		Key:      r[0].str,
		MRKey:    r[1].str,
		UserKey:  r[2].str,
		IsReview: uint8(r[3].u64),
		Created:  r[4].tm,
		Updated:  r[5].tm,
		Deleted:  timePtr(r[6]),
		Status:   int8(r[7].i64),
	}
}

func decodeActivityRow(r []decodedVal) OldActivity {
	return OldActivity{
		Key:           r[0].str,
		Type:          int32(r[1].i64),
		UserKey:       r[2].str,
		RelativeGKey:  strPtr(r[3]),
		RelativeRKey:  strPtr(r[4]),
		RelativeMRKey: strPtr(r[5]),
		Data:          strPtr(r[6]),
		Created:       r[7].tm,
		Updated:       r[8].tm,
		Deleted:       timePtr(r[9]),
		Status:        uint8(r[10].u64),
	}
}
