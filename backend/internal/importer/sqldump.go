package importer

import (
	"bufio"
	"fmt"
	"os"
	"strconv"
	"strings"
	"time"
)

// parseSQLDumpFile 解析 mysqldump / mariadb-dump 导出的 SQL 备份文件中的 INSERT 语句。
func parseSQLDumpFile(path string) (*BackupData, error) {
	f, err := os.Open(path)
	if err != nil {
		return nil, fmt.Errorf("打开 SQL 备份文件失败: %w", err)
	}
	defer f.Close()

	out := &BackupData{DBSource: "sql"}
	scanner := bufio.NewScanner(f)
	// mysqldump 单行 INSERT 可能很大，放宽到 32MB。
	scanner.Buffer(make([]byte, 64*1024), 32*1024*1024)

	var stmtBuf strings.Builder
	inInsert := false

	for scanner.Scan() {
		line := strings.TrimSpace(scanner.Text())
		if line == "" || strings.HasPrefix(line, "--") || strings.HasPrefix(line, "/*") {
			continue
		}
		if !inInsert {
			upper := strings.ToUpper(line)
			if strings.HasPrefix(upper, "INSERT INTO ") || strings.HasPrefix(upper, "INSERT IGNORE INTO ") {
				inInsert = true
				stmtBuf.Reset()
				stmtBuf.WriteString(line)
				if strings.HasSuffix(line, ";") {
					parseInsertStatement(stmtBuf.String(), out)
					inInsert = false
				}
			}
		} else {
			stmtBuf.WriteByte(' ')
			stmtBuf.WriteString(line)
			if strings.HasSuffix(line, ";") {
				parseInsertStatement(stmtBuf.String(), out)
				inInsert = false
			}
		}
	}
	if err := scanner.Err(); err != nil {
		return nil, fmt.Errorf("读取 SQL 备份文件失败: %w", err)
	}
	return out, nil
}

func parseInsertStatement(stmt string, out *BackupData) {
	upper := strings.ToUpper(stmt)
	valIdx := strings.Index(upper, " VALUES")
	if valIdx < 0 {
		return
	}
	header := stmt[:valIdx]
	valuesPart := strings.TrimSpace(stmt[valIdx+len(" VALUES"):])
	valuesPart = strings.TrimSuffix(valuesPart, ";")

	tableName, colNames := parseInsertHeader(header)
	if tableName == "" {
		return
	}
	tuples := parseSQLValueTuples(valuesPart)
	for _, tup := range tuples {
		applySQLTuple(tableName, colNames, tup, out)
	}
}

func parseInsertHeader(header string) (string, []string) {
	h := strings.TrimSpace(header)
	// 去掉 INSERT [IGNORE] INTO
	upper := strings.ToUpper(h)
	switch {
	case strings.HasPrefix(upper, "INSERT IGNORE INTO "):
		h = strings.TrimSpace(h[len("INSERT IGNORE INTO "):])
	case strings.HasPrefix(upper, "INSERT INTO "):
		h = strings.TrimSpace(h[len("INSERT INTO "):])
	default:
		return "", nil
	}

	var table string
	var cols []string
	if paren := strings.IndexByte(h, '('); paren >= 0 {
		table = strings.TrimSpace(h[:paren])
		endParen := strings.LastIndexByte(h, ')')
		if endParen > paren {
			for _, c := range strings.Split(h[paren+1:endParen], ",") {
				c = strings.Trim(strings.TrimSpace(c), "`\" ")
				if c != "" {
					cols = append(cols, c)
				}
			}
		}
	} else {
		table = h
	}
	// 处理 `db`.`table` 形式。
	if dot := strings.LastIndexByte(table, '.'); dot >= 0 {
		table = table[dot+1:]
	}
	table = strings.Trim(strings.TrimSpace(table), "`\" ")
	return strings.ToLower(table), cols
}

type sqlVal struct {
	isNull bool
	raw    string
}

func parseSQLValueTuples(s string) [][]sqlVal {
	var tuples [][]sqlVal
	n := len(s)
	i := 0
	for i < n {
		for i < n && s[i] != '(' {
			i++
		}
		if i >= n {
			break
		}
		i++ // skip '('
		var row []sqlVal
		for i < n {
			for i < n && (s[i] == ' ' || s[i] == '\t' || s[i] == '\r' || s[i] == '\n') {
				i++
			}
			if i >= n {
				break
			}
			if s[i] == ')' {
				i++
				break
			}
			if s[i] == '\'' {
				i++
				var sb strings.Builder
				for i < n {
					ch := s[i]
					if ch == '\\' && i+1 < n {
						i++
						switch s[i] {
						case 'n':
							sb.WriteByte('\n')
						case 'r':
							sb.WriteByte('\r')
						case 't':
							sb.WriteByte('\t')
						case '0':
							sb.WriteByte(0)
						default:
							sb.WriteByte(s[i])
						}
						i++
						continue
					}
					if ch == '\'' {
						if i+1 < n && s[i+1] == '\'' {
							sb.WriteByte('\'')
							i += 2
							continue
						}
						i++
						break
					}
					sb.WriteByte(ch)
					i++
				}
				row = append(row, sqlVal{raw: sb.String()})
			} else {
				start := i
				for i < n && s[i] != ',' && s[i] != ')' {
					i++
				}
				tok := strings.TrimSpace(s[start:i])
				if strings.EqualFold(tok, "NULL") {
					row = append(row, sqlVal{isNull: true})
				} else {
					row = append(row, sqlVal{raw: tok})
				}
			}
			for i < n && (s[i] == ' ' || s[i] == '\t' || s[i] == '\r' || s[i] == '\n') {
				i++
			}
			if i < n && s[i] == ',' {
				i++
				continue
			}
			if i < n && s[i] == ')' {
				i++
				break
			}
		}
		if len(row) > 0 {
			tuples = append(tuples, row)
		}
	}
	return tuples
}

func sqlRowToMap(schema []innoColDef, cols []string, tup []sqlVal) []sqlVal {
	if len(cols) == 0 {
		out := make([]sqlVal, len(schema))
		for i := range schema {
			if i < len(tup) {
				out[i] = tup[i]
			} else {
				out[i] = sqlVal{isNull: true}
			}
		}
		return out
	}
	idx := make(map[string]int, len(cols))
	for i, c := range cols {
		idx[strings.ToLower(c)] = i
	}
	out := make([]sqlVal, len(schema))
	for i, def := range schema {
		if pos, ok := idx[def.name]; ok && pos < len(tup) {
			out[i] = tup[pos]
		} else {
			out[i] = sqlVal{isNull: true}
		}
	}
	return out
}

func parseSQLTime(v sqlVal) time.Time {
	if v.isNull || v.raw == "" || strings.HasPrefix(v.raw, "0000-00-00") {
		return time.Time{}
	}
	if t, err := time.ParseInLocation("2006-01-02 15:04:05", v.raw, time.Local); err == nil {
		return t
	}
	return time.Time{}
}

func sqlStrPtr(v sqlVal) *string {
	if v.isNull {
		return nil
	}
	s := v.raw
	return &s
}

func sqlTimePtr(v sqlVal) *time.Time {
	t := parseSQLTime(v)
	if t.IsZero() {
		return nil
	}
	return &t
}

func sqlInt(v sqlVal) int64 {
	if v.isNull {
		return 0
	}
	n, _ := strconv.ParseInt(v.raw, 10, 64)
	return n
}

func sqlUint(v sqlVal) uint64 {
	if v.isNull {
		return 0
	}
	n, _ := strconv.ParseUint(v.raw, 10, 64)
	return n
}

func applySQLTuple(table string, cols []string, tup []sqlVal, out *BackupData) {
	switch table {
	case "cc_users":
		r := sqlRowToMap(schemaUsers, cols, tup)
		var cc *int32
		if !r[6].isNull {
			v := int32(sqlInt(r[6]))
			cc = &v
		}
		out.Users = append(out.Users, OldUser{
			Key: r[0].raw, Email: r[1].raw, Password: r[2].raw, Name: r[3].raw,
			Avatar: sqlStrPtr(r[4]), Tel: sqlStrPtr(r[5]), CallingCode: cc,
			Team: sqlStrPtr(r[7]), Role: sqlStrPtr(r[8]), Location: sqlStrPtr(r[9]),
			NotificationStatus: uint32(sqlUint(r[10])), RegisterIP: r[11].raw,
			TwoFA: sqlStrPtr(r[12]), Admin: uint8(sqlUint(r[13])),
			Created: parseSQLTime(r[14]), Updated: parseSQLTime(r[15]), Status: int8(sqlInt(r[16])),
		})
	case "cc_commit_emails":
		r := sqlRowToMap(schemaCommitEmails, cols, tup)
		out.CommitEmails = append(out.CommitEmails, OldCommitEmail{
			Key: r[0].raw, UserKey: r[1].raw, Email: r[2].raw, IsCheck: uint8(sqlUint(r[3])),
			Created: parseSQLTime(r[4]), Updated: parseSQLTime(r[5]), Deleted: sqlTimePtr(r[6]), Status: uint8(sqlUint(r[7])),
		})
	case "cc_ssh_keys":
		r := sqlRowToMap(schemaSSHKeys, cols, tup)
		var st *uint8
		if !r[9].isNull {
			v := uint8(sqlUint(r[9]))
			st = &v
		}
		out.SSHKeys = append(out.SSHKeys, OldSSHKey{
			Key: r[0].raw, UserKey: r[1].raw, Name: r[2].raw, KeyType: r[3].raw,
			KeyHash: r[4].raw, KeyData: r[5].raw,
			Created: parseSQLTime(r[6]), Updated: parseSQLTime(r[7]), Deleted: sqlTimePtr(r[8]), Status: st,
		})
	case "cc_groups":
		r := sqlRowToMap(schemaGroups, cols, tup)
		out.Groups = append(out.Groups, OldGroup{
			Key: r[0].raw, UserKey: r[1].raw, Type: uint8(sqlUint(r[2])),
			DisplayName: r[3].raw, Name: r[4].raw, Description: r[5].raw, Avatar: sqlStrPtr(r[6]),
			Created: parseSQLTime(r[7]), Updated: parseSQLTime(r[8]), Deleted: sqlTimePtr(r[9]), Status: uint8(sqlUint(r[10])),
		})
	case "cc_group_members":
		r := sqlRowToMap(schemaGroupMembers, cols, tup)
		out.GroupMembers = append(out.GroupMembers, OldGroupMember{
			Key: r[0].raw, GroupKey: r[1].raw, UserKey: r[2].raw, Role: uint8(sqlUint(r[3])),
			Created: parseSQLTime(r[4]), Updated: parseSQLTime(r[5]), Deleted: sqlTimePtr(r[6]), Status: uint8(sqlUint(r[7])),
		})
	case "cc_repositories":
		r := sqlRowToMap(schemaRepositories, cols, tup)
		out.Repositories = append(out.Repositories, OldRepository{
			Key: r[0].raw, UserKey: r[1].raw, GroupKey: r[2].raw, ForkRepoKey: sqlStrPtr(r[3]),
			DisplayName: r[4].raw, Name: r[5].raw, Path: r[6].raw, Description: r[7].raw,
			Avatar: sqlStrPtr(r[8]), DefaultBranchName: sqlStrPtr(r[9]),
			Created: parseSQLTime(r[10]), Updated: parseSQLTime(r[11]), Deleted: sqlTimePtr(r[12]), Status: uint8(sqlUint(r[13])),
		})
	case "cc_repository_members":
		r := sqlRowToMap(schemaRepositoryMembers, cols, tup)
		out.RepositoryMembers = append(out.RepositoryMembers, OldRepositoryMember{
			Key: r[0].raw, RepoKey: r[1].raw, UserKey: r[2].raw, Role: uint8(sqlUint(r[3])),
			Created: parseSQLTime(r[4]), Updated: parseSQLTime(r[5]), Deleted: sqlTimePtr(r[6]), Status: uint8(sqlUint(r[7])),
		})
	case "cc_proteced_branch_rules":
		r := sqlRowToMap(schemaProtectedBranches, cols, tup)
		out.ProtectedBranches = append(out.ProtectedBranches, OldProtectedBranch{
			Key: r[0].raw, RepoKey: r[1].raw, Rule: r[2].raw,
			PushMinRoleID: int8(sqlInt(r[3])), MergeMinRoleID: int8(sqlInt(r[4])),
			Created: parseSQLTime(r[5]), Updated: parseSQLTime(r[6]), Deleted: sqlTimePtr(r[7]), Status: int8(sqlInt(r[8])),
		})
	case "cc_repository_webhooks":
		r := sqlRowToMap(schemaWebhooks, cols, tup)
		out.Webhooks = append(out.Webhooks, OldWebhook{
			Key: r[0].raw, RepoKey: r[1].raw, UserKey: r[2].raw,
			URL: r[3].raw, Secret: r[4].raw, Events: r[5].raw, Active: int8(sqlInt(r[6])),
			Created: parseSQLTime(r[7]), Updated: parseSQLTime(r[8]),
		})
	case "cc_merge_requests":
		r := sqlRowToMap(schemaMergeRequests, cols, tup)
		out.MergeRequests = append(out.MergeRequests, OldMergeRequest{
			Key: r[0].raw, UserKey: r[1].raw, MergeUserKey: sqlStrPtr(r[2]),
			SourceMergedHash: sqlStrPtr(r[3]), SourceRepoKey: r[4].raw, SourceBranch: r[5].raw,
			TargetMergedHash: sqlStrPtr(r[6]), TargetRepoKey: r[7].raw, TargetBranch: r[8].raw,
			StartHash: r[9].raw, MRID: uint32(sqlUint(r[10])), Title: r[11].raw, Description: sqlStrPtr(r[12]),
			ProceedStatus: int8(sqlInt(r[13])), Created: parseSQLTime(r[14]), MergeTime: parseSQLTime(r[15]),
			CloseTime: parseSQLTime(r[16]), Updated: parseSQLTime(r[17]), Deleted: sqlTimePtr(r[18]), Status: uint8(sqlUint(r[19])),
		})
	case "cc_merge_request_reviewers":
		r := sqlRowToMap(schemaMergeRequestReviewers, cols, tup)
		out.MergeRequestReviewers = append(out.MergeRequestReviewers, OldMergeRequestReviewer{
			Key: r[0].raw, MRKey: r[1].raw, UserKey: r[2].raw, IsReview: uint8(sqlUint(r[3])),
			Created: parseSQLTime(r[4]), Updated: parseSQLTime(r[5]), Deleted: sqlTimePtr(r[6]), Status: int8(sqlInt(r[7])),
		})
	case "cc_activities":
		r := sqlRowToMap(schemaActivities, cols, tup)
		out.Activities = append(out.Activities, OldActivity{
			Key: r[0].raw, Type: int32(sqlInt(r[1])), UserKey: r[2].raw,
			RelativeGKey: sqlStrPtr(r[3]), RelativeRKey: sqlStrPtr(r[4]), RelativeMRKey: sqlStrPtr(r[5]),
			Data: sqlStrPtr(r[6]), Created: parseSQLTime(r[7]), Updated: parseSQLTime(r[8]),
			Deleted: sqlTimePtr(r[9]), Status: uint8(sqlUint(r[10])),
		})
	}
}
