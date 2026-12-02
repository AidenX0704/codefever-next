import { ApiError, errorMessage, get, post, type PostBody } from './client'

/** 后端扫描预览接口返回的完整数据结构（字段与 backend/internal/importer/types.go 一一对应）。 */
export interface ManifestUser {
  key: string
  name: string
  email: string
  admin: boolean
  exists: boolean
  created: number
}

export interface ManifestGroup {
  key: string
  name: string
  displayName: string
  type: number
  ownerKey: string
  ownerName: string
  repoCount: number
  exists: boolean
  created: number
}

export interface ManifestRepo {
  key: string
  name: string
  displayName: string
  groupKey: string
  groupName: string
  ownerKey: string
  ownerName: string
  gitDir: string
  defaultBranch: string
  hasGitData: boolean
  gitSizeBytes: number
  exists: boolean
  created: number
}

export interface ManifestCounts {
  users: number
  usersExisting: number
  groups: number
  groupsExisting: number
  groupMembers: number
  repositories: number
  reposExisting: number
  repoMembers: number
  mergeRequests: number
  protectedBranches: number
  webhooks: number
  sshKeys: number
  commitEmails: number
  activities: number
  avatars: number
  gitTotalBytes: number
}

export interface ScanManifest {
  sessionId: string
  sourceType: 'upload' | 'local'
  dbSource: 'innodb_redo' | 'innodb_ibd' | 'sql'
  users: ManifestUser[]
  groups: ManifestGroup[]
  repositories: ManifestRepo[]
  counts: ManifestCounts
  warnings: string[]
}

export interface ImportOptions {
  sessionId: string
  userKeys: string[]
  groupKeys: string[]
  repoKeys: string[]
  includeMembers: boolean
  includeMergeRequests: boolean
  includeProtectedBranches: boolean
  includeWebhooks: boolean
  includeActivities: boolean
  includeSSHKeys: boolean
  includeAvatars: boolean
}

export interface CategoryStats {
  total: number
  imported: number
  skipped: number
  failed: number
}

export interface JobLogEntry {
  time: string
  level: 'info' | 'warn' | 'error'
  message: string
}

export interface ImportJobSnapshot {
  jobId: string
  sessionId: string
  state: 'running' | 'done' | 'failed' | 'canceled'
  phase: 'preparing' | 'users' | 'groups' | 'repositories' | 'extras' | 'avatars' | 'done' | 'failed' | 'canceled'
  percent: number
  currentItem: string
  startedAt: string
  finishedAt?: string
  error?: string
  stats: Record<string, CategoryStats>
  logs: JobLogEntry[]
}

export interface ClientGitSummary {
  gitDirs: Record<string, number>
  avatarCount: number
}

export interface IndexedBackupFile {
  relPath: string
  file: File
}

export interface ClassifiedBackupFolder {
  rootName: string
  totalRelevantFiles: number
  dbFiles: IndexedBackupFile[]
  gitFilesByDir: Map<string, IndexedBackupFile[]>
  avatarFiles: IndexedBackupFile[]
  summary: ClientGitSummary
}

export interface UploadProgress {
  uploadedBytes: number
  totalBytes: number
  uploadedFiles: number
  totalFiles: number
  currentFile: string
  percent: number
}

const CHUNK_SIZE = 4 * 1024 * 1024 // 4MB：远低于 nginx 20MB 限制，兼容大 pack 文件
const MAX_BATCH_BYTES = 4 * 1024 * 1024
const MAX_BATCH_FILES = 40

/**
 * 将浏览器 `<input webkitdirectory>` 返回的 FileList 过滤并按用途分类。
 *
 * 自动剔除 logs/、env/、db/mysql/、db/sys/、db/ibdata1、.DS_Store 与 git hooks，
 * 只保留迁移真正需要的数据库文件、Git 裸仓库与头像文件。
 */
export function classifyBackupFolder(fileList: FileList | ReadonlyArray<File>): ClassifiedBackupFolder {
  const files = Array.from(fileList)
  const dbFiles: IndexedBackupFile[] = []
  const gitFilesByDir = new Map<string, IndexedBackupFile[]>()
  const avatarFiles: IndexedBackupFile[] = []
  const gitDirs: Record<string, number> = {}
  let rootName = ''

  for (const file of files) {
    const rawRel = ((file as File & { webkitRelativePath?: string }).webkitRelativePath || file.name).replace(/\\/g, '/')
    const segs = rawRel.split('/').filter(Boolean)
    if (segs.length === 0) {
      continue
    }
    if (!rootName && segs.length > 1) {
      rootName = segs[0]
    }
    // 去掉用户选中的最外层目录名（如 codefever-data-backup/db/... -> db/...）
    const rel = segs.length > 1 ? segs.slice(1).join('/') : segs[0]
    const baseName = segs[segs.length - 1]
    if (baseName.startsWith('.')) {
      continue
    }

    // 1. 数据库文件：db/ib_logfile0、db/codefever_community/cc_*.ibd、或 *.sql
    if (
      rel === 'db/ib_logfile0' ||
      rel === 'ib_logfile0' ||
      (/^db\/codefever_community\/cc_[a-z_]+\.ibd$/i.test(rel)) ||
      (/^codefever_community\/cc_[a-z_]+\.ibd$/i.test(rel)) ||
      (/^(db\/)?[^/]+\.sql$/i.test(rel))
    ) {
      const normalizedRel = rel === 'ib_logfile0' ? 'db/ib_logfile0' : rel
      dbFiles.push({ relPath: normalizedRel, file })
      continue
    }

    // 2. Git 裸仓库：git-storage/<dir>/**（跳过 hooks/，后端会统一重建软链）
    if (rel.startsWith('git-storage/')) {
      const rest = rel.slice('git-storage/'.length)
      const slash = rest.indexOf('/')
      if (slash <= 0) {
        continue
      }
      const dirName = rest.slice(0, slash)
      const innerPath = rest.slice(slash + 1)
      if (innerPath === 'hooks' || innerPath.startsWith('hooks/')) {
        continue
      }
      let bucket = gitFilesByDir.get(dirName)
      if (!bucket) {
        bucket = []
        gitFilesByDir.set(dirName, bucket)
      }
      bucket.push({ relPath: rel, file })
      gitDirs[dirName] = (gitDirs[dirName] ?? 0) + file.size
      continue
    }

    // 3. 头像文件：file-storage/avatar/**
    if (rel.startsWith('file-storage/avatar/')) {
      avatarFiles.push({ relPath: rel, file })
    }
  }

  let gitFileTotal = 0
  for (const list of gitFilesByDir.values()) {
    gitFileTotal += list.length
  }

  return {
    rootName: rootName || 'backup',
    totalRelevantFiles: dbFiles.length + gitFileTotal + avatarFiles.length,
    dbFiles,
    gitFilesByDir,
    avatarFiles,
    summary: {
      gitDirs,
      avatarCount: avatarFiles.length,
    },
  }
}

/**
 * 裁剪 MariaDB 10.5+ PHYS 格式 ib_logfile0 尾部未使用的全零块。
 *
 * 旧版 MariaDB 默认预分配 96MB 的 ib_logfile0，但实际有效日志通常只有几 MB。
 * 在浏览器端顺序扫描 512 字节块头找到最后一个有效块后截断，可把元数据上传耗时
 * 从几十秒压缩到 1 秒以内。
 */
async function sliceActiveRedoLog(file: File): Promise<Blob> {
  if (file.size <= 4096) {
    return file
  }
  const headBuf = new Uint8Array(await file.slice(0, 4).arrayBuffer())
  if (headBuf[0] !== 0x50 || headBuf[1] !== 0x48 || headBuf[2] !== 0x59 || headBuf[3] !== 0x53) {
    // 非 PHYS 格式原样上传
    return file
  }

  const BLOCK = 512
  const SCAN_WINDOW = 2 * 1024 * 1024
  let offset = 2048
  let lastBlkNo = -1

  while (offset < file.size) {
    const end = Math.min(file.size, offset + SCAN_WINDOW)
    const buf = await file.slice(offset, end).arrayBuffer()
    const view = new DataView(buf)
    for (let pos = 0; pos + BLOCK <= buf.byteLength; pos += BLOCK) {
      const blkNo = view.getUint32(pos, false) & 0x7fffffff
      const dataLen = view.getUint16(pos + 4, false)
      if (blkNo === 0 || dataLen === 0) {
        return file.slice(0, offset + pos)
      }
      if (lastBlkNo >= 0 && blkNo !== lastBlkNo + 1) {
        return file.slice(0, offset + pos)
      }
      lastBlkNo = blkNo
      if (dataLen < BLOCK) {
        return file.slice(0, offset + pos + BLOCK)
      }
    }
    offset = end
  }
  return file
}

export async function createImportSession(): Promise<string> {
  const { data } = await post<{ sessionId?: string }>('/api/admin/importSessionCreate', {})
  if (!data?.sessionId) {
    throw new ApiError(0x0200, errorMessage(0x0200))
  }
  return data.sessionId
}

export async function scanLocalBackup(localPath: string): Promise<ScanManifest> {
  const { data } = await post<ScanManifest>('/api/admin/importScan', { localPath })
  if (!data) {
    throw new ApiError(0x0200, errorMessage(0x0200))
  }
  return data
}

export async function scanUploadedBackup(sessionId: string, summary: ClientGitSummary): Promise<ScanManifest> {
  const { data } = await post<ScanManifest>('/api/admin/importScan', {
    sessionId,
    gitSummary: JSON.stringify(summary),
  })
  if (!data) {
    throw new ApiError(0x0200, errorMessage(0x0200))
  }
  return data
}

export async function startImportJob(options: ImportOptions): Promise<ImportJobSnapshot> {
  const { data } = await post<ImportJobSnapshot>('/api/admin/importStart', {
    options: JSON.stringify(options),
  })
  if (!data) {
    throw new ApiError(0x0200, errorMessage(0x0200))
  }
  return data
}

export async function fetchImportStatus(jobId?: string): Promise<ImportJobSnapshot | null> {
  const { data } = await get<ImportJobSnapshot | null>('/api/admin/importStatus', jobId ? { jobId } : {})
  return data ?? null
}

export async function cancelImportJob(params: { jobId?: string; sessionId?: string }): Promise<void> {
  await post('/api/admin/importCancel', {
    jobId: params.jobId ?? '',
    sessionId: params.sessionId ?? '',
  })
}

/**
 * 将选中的文件列表（支持大文件分片 + 小文件合批）可靠上传到指定暂存会话。
 */
export async function uploadBackupFiles(
  sessionId: string,
  entries: ReadonlyArray<IndexedBackupFile>,
  options?: {
    trimRedoLog?: boolean
    signal?: AbortSignal
    onProgress?: (progress: UploadProgress) => void
  },
): Promise<void> {
  const prepared: Array<{ relPath: string; blob: Blob }> = []
  let totalBytes = 0

  for (const item of entries) {
    if (options?.signal?.aborted) {
      throw new Error('已取消上传')
    }
    let blob: Blob = item.file
    if (options?.trimRedoLog && item.relPath.endsWith('ib_logfile0')) {
      blob = await sliceActiveRedoLog(item.file)
    }
    prepared.push({ relPath: item.relPath, blob })
    totalBytes += blob.size
  }

  let uploadedBytes = 0
  let uploadedFiles = 0
  const totalFiles = prepared.length

  const report = (currentFile: string) => {
    const percent = totalBytes > 0 ? Math.min(100, Math.round((uploadedBytes / totalBytes) * 100)) : 100
    options?.onProgress?.({
      uploadedBytes,
      totalBytes,
      uploadedFiles,
      totalFiles,
      currentFile,
      percent,
    })
  }

  let batch: Array<{ relPath: string; blob: Blob }> = []
  let batchBytes = 0

  const flushBatch = async () => {
    if (batch.length === 0) {
      return
    }
    if (options?.signal?.aborted) {
      throw new Error('已取消上传')
    }
    const meta = batch.map((b) => ({ relPath: b.relPath, offset: 0 }))
    const body: PostBody = {
      sessionId,
      meta: JSON.stringify(meta),
    }
    batch.forEach((item, idx) => {
      body[`file_${idx}`] = item.blob
    })
    const lastRel = batch[batch.length - 1].relPath
    await post('/api/admin/importUploadChunk', body)
    uploadedBytes += batchBytes
    uploadedFiles += batch.length
    report(lastRel)
    batch = []
    batchBytes = 0
  }

  for (const item of prepared) {
    if (options?.signal?.aborted) {
      throw new Error('已取消上传')
    }
    // 超过单分片上限的大文件走流式分片上传
    if (item.blob.size > CHUNK_SIZE) {
      await flushBatch()
      let offset = 0
      while (offset < item.blob.size) {
        if (options?.signal?.aborted) {
          throw new Error('已取消上传')
        }
        const chunk = item.blob.slice(offset, offset + CHUNK_SIZE)
        await post('/api/admin/importUploadChunk', {
          sessionId,
          relPath: item.relPath,
          offset,
          file: chunk,
        })
        offset += chunk.size
        uploadedBytes += chunk.size
        report(item.relPath)
      }
      uploadedFiles++
      report(item.relPath)
      continue
    }

    if (batch.length >= MAX_BATCH_FILES || batchBytes + item.blob.size > MAX_BATCH_BYTES) {
      await flushBatch()
    }
    batch.push(item)
    batchBytes += item.blob.size
  }

  await flushBatch()
}
