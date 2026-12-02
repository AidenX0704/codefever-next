import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router'

import {
  cancelImportJob,
  classifyBackupFolder,
  createImportSession,
  fetchImportStatus,
  scanLocalBackup,
  scanUploadedBackup,
  startImportJob,
  uploadBackupFiles,
  type ClassifiedBackupFolder,
  type ImportJobSnapshot,
  type IndexedBackupFile,
  type ScanManifest,
  type UploadProgress,
} from '@/api/adminImport'
import { Button } from '@/components/unit/Button'
import { Card } from '@/components/unit/Card'
import { Checkbox } from '@/components/unit/Choices'
import { FormattedTime } from '@/components/unit/FormattedTime'
import { Icon } from '@/components/unit/Icon'
import { SectionCard } from '@/components/unit/SectionCard'
import { Tabs } from '@/components/unit/Tabs'
import { Tag } from '@/components/unit/Tag'
import { TextField } from '@/components/unit/TextField'
import { useToast } from '@/components/unit/Toast'
import { checkCircleIcon, databaseIcon, folderOpenIcon, uploadIcon, warningCircleIcon } from '@/config/icons'
import { useAppData } from '@/features/app-data/AppDataProvider'
import { formatBytes } from '@/helpers/format'
import { useT } from '@/i18n'

type StepKey = 'select' | 'preview' | 'progress'
type SourceMode = 'upload' | 'local'
type PreviewTab = 'repos' | 'groups' | 'users'

const STAT_LABEL_KEYS: ReadonlyArray<{ key: string; labelKey: string }> = [
  { key: 'users', labelKey: 'adminImport.catUsers' },
  { key: 'groups', labelKey: 'adminImport.catGroups' },
  { key: 'repositories', labelKey: 'adminImport.catRepositories' },
  { key: 'members', labelKey: 'adminImport.catMembers' },
  { key: 'mergeRequests', labelKey: 'adminImport.catMergeRequests' },
  { key: 'protectedBranches', labelKey: 'adminImport.catProtectedBranches' },
  { key: 'webhooks', labelKey: 'adminImport.catWebhooks' },
  { key: 'activities', labelKey: 'adminImport.catActivities' },
  { key: 'sshKeys', labelKey: 'adminImport.catSSHKeys' },
  { key: 'avatars', labelKey: 'adminImport.catAvatars' },
]

function toggleInSet(prev: Set<string>, key: string): Set<string> {
  const next = new Set(prev)
  if (next.has(key)) {
    next.delete(key)
  } else {
    next.add(key)
  }
  return next
}

/**
 * 管理后台 · 旧版 CodeFever 数据导入（`/admin/import`）。
 *
 * 三步引导：
 *   1. 选择数据目录（浏览器选择本地备份文件夹分片上传 / 服务端目录路径直读）；
 *   2. 预览数据库扫描结果（冲突自动标注，按仓库 / 仓库组 / 用户及附加项精细勾选）；
 *   3. 实时进度条、分项统计与执行日志。
 */
export default function AdminDataImport() {
  const t = useT()
  const toast = useToast()
  const navigate = useNavigate()
  const { refresh } = useAppData()

  const [step, setStep] = useState<StepKey>('select')
  const [mode, setMode] = useState<SourceMode>('upload')
  const [localPath, setLocalPath] = useState('')

  const [classified, setClassified] = useState<ClassifiedBackupFolder | null>(null)
  const [scanning, setScanning] = useState(false)
  const [scanError, setScanError] = useState('')
  const [manifest, setManifest] = useState<ScanManifest | null>(null)

  const [previewTab, setPreviewTab] = useState<PreviewTab>('repos')
  const [searchKeyword, setSearchKeyword] = useState('')

  const [selectedRepos, setSelectedRepos] = useState<Set<string>>(() => new Set())
  const [selectedGroups, setSelectedGroups] = useState<Set<string>>(() => new Set())
  const [selectedUsers, setSelectedUsers] = useState<Set<string>>(() => new Set())

  const [includeMembers, setIncludeMembers] = useState(true)
  const [includeMergeRequests, setIncludeMergeRequests] = useState(true)
  const [includeProtectedBranches, setIncludeProtectedBranches] = useState(true)
  const [includeWebhooks, setIncludeWebhooks] = useState(true)
  const [includeActivities, setIncludeActivities] = useState(true)
  const [includeSSHKeys, setIncludeSSHKeys] = useState(true)
  const [includeAvatars, setIncludeAvatars] = useState(true)

  const [uploadProgress, setUploadProgress] = useState<UploadProgress | null>(null)
  const [job, setJob] = useState<ImportJobSnapshot | null>(null)
  const [running, setRunning] = useState(false)

  const folderInputRef = useRef<HTMLInputElement | null>(null)
  const abortRef = useRef<AbortController | null>(null)
  const pollTimerRef = useRef<number | null>(null)
  const logBoxRef = useRef<HTMLDivElement | null>(null)

  // 原生 webkitdirectory 属性需通过 DOM ref 赋值以兼容严格 TS 类型。
  useEffect(() => {
    const input = folderInputRef.current
    if (input) {
      input.setAttribute('webkitdirectory', '')
      input.setAttribute('directory', '')
    }
  }, [mode, step])

  const stopPolling = useCallback(() => {
    if (pollTimerRef.current !== null) {
      window.clearInterval(pollTimerRef.current)
      pollTimerRef.current = null
    }
  }, [])

  const startPolling = useCallback(
    (jobId: string) => {
      stopPolling()
      const poll = async () => {
        try {
          const snap = await fetchImportStatus(jobId)
          if (!snap) {
            return
          }
          setJob(snap)
          if (snap.state !== 'running') {
            stopPolling()
            setRunning(false)
            if (snap.state === 'done') {
              void refresh()
            }
          }
        } catch {
          // 短暂网络波动不中断轮询
        }
      }
      void poll()
      pollTimerRef.current = window.setInterval(() => {
        void poll()
      }, 600)
    },
    [refresh, stopPolling],
  )

  // 页面挂载时检查是否已有后台运行中的导入任务（刷新页面可无缝续看进度）。
  useEffect(() => {
    let cancelled = false
    fetchImportStatus()
      .then((snap) => {
        if (!cancelled && snap && snap.state === 'running') {
          setJob(snap)
          setRunning(true)
          setStep('progress')
          startPolling(snap.jobId)
        }
      })
      .catch(() => {})
    return () => {
      cancelled = true
      stopPolling()
      abortRef.current?.abort()
    }
  }, [startPolling, stopPolling])

  // 日志更新时自动滚动到底部。
  useEffect(() => {
    const el = logBoxRef.current
    if (el) {
      el.scrollTop = el.scrollHeight
    }
  }, [job?.logs.length])

  const applyManifest = useCallback((m: ScanManifest) => {
    setManifest(m)
    // 默认勾选全部"待导入（非冲突）"项，冲突项默认取消勾选但允许用户查看。
    setSelectedRepos(new Set(m.repositories.filter((r) => !r.exists).map((r) => r.key)))
    setSelectedGroups(new Set(m.groups.filter((g) => !g.exists).map((g) => g.key)))
    setSelectedUsers(new Set(m.users.filter((u) => !u.exists).map((u) => u.key)))
    setIncludeMembers(true)
    setIncludeMergeRequests(m.counts.mergeRequests > 0)
    setIncludeProtectedBranches(m.counts.protectedBranches > 0)
    setIncludeWebhooks(m.counts.webhooks > 0)
    setIncludeActivities(m.counts.activities > 0)
    setIncludeSSHKeys(m.counts.sshKeys > 0)
    setIncludeAvatars(m.counts.avatars > 0)
    setPreviewTab('repos')
    setSearchKeyword('')
    setStep('preview')
  }, [])

  const handleFolderChange = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const files = event.target.files
    if (!files || files.length === 0) {
      return
    }
    setScanError('')
    const parsed = classifyBackupFolder(files)
    setClassified(parsed)

    if (parsed.dbFiles.length === 0) {
      setScanError(t('adminImport.noDbFound'))
      return
    }

    // 选中文件夹后立即上传元数据并扫描预览（自动截断 ib_logfile0 尾部全零区，秒级完成）。
    setScanning(true)
    const ac = new AbortController()
    abortRef.current = ac
    try {
      const sessionId = await createImportSession()
      await uploadBackupFiles(sessionId, parsed.dbFiles, {
        trimRedoLog: true,
        signal: ac.signal,
      })
      const result = await scanUploadedBackup(sessionId, parsed.summary)
      applyManifest(result)
    } catch (error: unknown) {
      const msg = error instanceof Error ? error.message : t('base_error_message')
      setScanError(msg)
      toast.error(msg)
    } finally {
      setScanning(false)
      event.target.value = ''
    }
  }

  const handleLocalScan = async () => {
    const trimmed = localPath.trim()
    if (!trimmed) {
      setScanError(t('adminImport.localPathPlaceholder'))
      return
    }
    setScanError('')
    setScanning(true)
    try {
      const result = await scanLocalBackup(trimmed)
      setClassified(null)
      applyManifest(result)
    } catch (error: unknown) {
      const msg = error instanceof Error ? error.message : t('base_error_message')
      setScanError(msg)
      toast.error(msg)
    } finally {
      setScanning(false)
    }
  }

  const handleReset = () => {
    stopPolling()
    abortRef.current?.abort()
    if (manifest?.sessionId && manifest.sourceType === 'upload' && !running) {
      void cancelImportJob({ sessionId: manifest.sessionId }).catch(() => {})
    }
    setManifest(null)
    setClassified(null)
    setUploadProgress(null)
    setJob(null)
    setRunning(false)
    setScanError('')
    setStep('select')
  }

  const handleStartImport = async () => {
    if (!manifest) {
      return
    }
    const repoKeys = Array.from(selectedRepos)
    const groupKeys = Array.from(selectedGroups)
    const userKeys = Array.from(selectedUsers)
    if (repoKeys.length === 0 && groupKeys.length === 0 && userKeys.length === 0 && !includeAvatars) {
      toast.error(t('message.missingParameter'))
      return
    }

    setStep('progress')
    setRunning(true)
    setJob(null)
    setUploadProgress(null)

    const ac = new AbortController()
    abortRef.current = ac

    try {
      // 浏览器上传模式：按需只上传本次勾选且未冲突的 Git 裸仓库与头像文件。
      if (manifest.sourceType === 'upload' && classified) {
        const toUpload: IndexedBackupFile[] = []
        const selectedRepoSet = new Set(repoKeys)
        for (const repo of manifest.repositories) {
          if (!selectedRepoSet.has(repo.key) || repo.exists || !repo.gitDir) {
            continue
          }
          const dirFiles = classified.gitFilesByDir.get(repo.gitDir)
          if (dirFiles) {
            toUpload.push(...dirFiles)
          }
        }
        if (includeAvatars && classified.avatarFiles.length > 0) {
          toUpload.push(...classified.avatarFiles)
        }
        if (toUpload.length > 0) {
          setUploadProgress({
            uploadedBytes: 0,
            totalBytes: toUpload.reduce((acc, f) => acc + f.file.size, 0),
            uploadedFiles: 0,
            totalFiles: toUpload.length,
            currentFile: toUpload[0].relPath,
            percent: 0,
          })
          await uploadBackupFiles(manifest.sessionId, toUpload, {
            signal: ac.signal,
            onProgress: (p) => setUploadProgress(p),
          })
        }
      }

      setUploadProgress(null)
      const initial = await startImportJob({
        sessionId: manifest.sessionId,
        userKeys,
        groupKeys,
        repoKeys,
        includeMembers,
        includeMergeRequests,
        includeProtectedBranches,
        includeWebhooks,
        includeActivities,
        includeSSHKeys,
        includeAvatars,
      })
      setJob(initial)
      startPolling(initial.jobId)
    } catch (error: unknown) {
      const msg = error instanceof Error ? error.message : t('base_error_message')
      setRunning(false)
      setUploadProgress(null)
      setJob({
        jobId: '',
        sessionId: manifest.sessionId,
        state: 'failed',
        phase: 'failed',
        percent: 0,
        currentItem: msg,
        startedAt: '',
        error: msg,
        stats: {},
        logs: [{ time: '', level: 'error', message: msg }],
      })
      toast.error(msg)
    }
  }

  const handleCancel = async () => {
    abortRef.current?.abort()
    stopPolling()
    if (job?.jobId) {
      try {
        await cancelImportJob({ jobId: job.jobId, sessionId: manifest?.sessionId })
      } catch {
        // 忽略取消时的网络异常
      }
    }
    setRunning(false)
  }

  const kw = searchKeyword.trim().toLowerCase()

  const filteredRepos = useMemo(() => {
    if (!manifest) return []
    if (!kw) return manifest.repositories
    return manifest.repositories.filter(
      (r) =>
        r.name.toLowerCase().includes(kw) ||
        r.displayName.toLowerCase().includes(kw) ||
        r.groupName.toLowerCase().includes(kw),
    )
  }, [manifest, kw])

  const filteredGroups = useMemo(() => {
    if (!manifest) return []
    if (!kw) return manifest.groups
    return manifest.groups.filter(
      (g) => g.name.toLowerCase().includes(kw) || g.displayName.toLowerCase().includes(kw),
    )
  }, [manifest, kw])

  const filteredUsers = useMemo(() => {
    if (!manifest) return []
    if (!kw) return manifest.users
    return manifest.users.filter(
      (u) => u.name.toLowerCase().includes(kw) || u.email.toLowerCase().includes(kw),
    )
  }, [manifest, kw])

  const dbSourceLabel = (src: ScanManifest['dbSource']) => {
    if (src === 'innodb_redo') return t('adminImport.dbSourceRedo')
    if (src === 'sql') return t('adminImport.dbSourceSql')
    return t('adminImport.dbSourceIbd')
  }

  const phaseLabel = (phase?: ImportJobSnapshot['phase']) => {
    switch (phase) {
      case 'users':
        return t('adminImport.phaseUsers')
      case 'groups':
        return t('adminImport.phaseGroups')
      case 'repositories':
        return t('adminImport.phaseRepositories')
      case 'extras':
        return t('adminImport.phaseExtras')
      case 'avatars':
        return t('adminImport.phaseAvatars')
      case 'done':
        return t('adminImport.phaseDone')
      case 'failed':
        return t('adminImport.phaseFailed')
      case 'canceled':
        return t('adminImport.phaseCanceled')
      default:
        return t('adminImport.phasePreparing')
    }
  }

  const stepIndex = step === 'select' ? 1 : step === 'preview' ? 2 : 3

  return (
    <div className="stack-lg">
      <div className="page-head">
        <div className="stack-sm">
          <h1 className="page-head__title">{t('adminImport.title')}</h1>
          <p className="muted">{t('adminImport.subtitle')}</p>
        </div>
      </div>

      {/* 三步进度指示条 */}
      <div className="import-steps" aria-label={t('adminImport.title')}>
        {[
          { num: 1, key: 'select', label: t('adminImport.stepSelect') },
          { num: 2, key: 'preview', label: t('adminImport.stepPreview') },
          { num: 3, key: 'progress', label: t('adminImport.stepProgress') },
        ].map((item) => {
          const isActive = stepIndex === item.num
          const isDone = stepIndex > item.num || (item.num === 3 && job?.state === 'done')
          return (
            <div
              key={item.key}
              className={`import-step${isActive ? ' import-step--active' : ''}${isDone ? ' import-step--done' : ''}`}
            >
              <span className="import-step__num">{item.num}</span>
              <span>{item.label}</span>
            </div>
          )
        })}
      </div>

      {/* ========================= 步骤 1：选择数据目录 ========================= */}
      {step === 'select' ? (
        <Card className="stack-md">
          <Tabs
            items={[
              { key: 'upload', label: t('adminImport.modeUpload') },
              { key: 'local', label: t('adminImport.modeLocal') },
            ]}
            value={mode}
            onChange={(next) => {
              setMode(next)
              setScanError('')
            }}
          />

          {mode === 'upload' ? (
            <div className="stack-md">
              <input
                ref={folderInputRef}
                type="file"
                multiple
                className="import-dropzone__file-input"
                onChange={handleFolderChange}
              />
              <div
                className="import-dropzone"
                role="button"
                tabIndex={0}
                onClick={() => {
                  if (!scanning) {
                    folderInputRef.current?.click()
                  }
                }}
                onKeyDown={(e) => {
                  if ((e.key === 'Enter' || e.key === ' ') && !scanning) {
                    e.preventDefault()
                    folderInputRef.current?.click()
                  }
                }}
              >
                <span className="import-dropzone__icon">
                  <Icon icon={folderOpenIcon} size={24} />
                </span>
                <h2 className="import-dropzone__title">{t('adminImport.pickFolderTitle')}</h2>
                <p className="import-dropzone__hint">{t('adminImport.pickFolderHint')}</p>
                <Button
                  variant="contained"
                  loading={scanning}
                  startIcon={<Icon icon={uploadIcon} size={16} />}
                  onClick={(e) => {
                    e.stopPropagation()
                    folderInputRef.current?.click()
                  }}
                >
                  {scanning ? t('adminImport.scanning') : t('adminImport.pickFolderBtn')}
                </Button>
              </div>

              {classified ? (
                <div className="import-selected-bar">
                  <span>
                    {t('adminImport.selectedFolder', {
                      s: classified.rootName,
                      n: classified.totalRelevantFiles,
                    })}
                  </span>
                  <span className="muted">
                    DB: {classified.dbFiles.length} · Git: {Object.keys(classified.summary.gitDirs).length} ·{' '}
                    Avatars: {classified.summary.avatarCount}
                  </span>
                </div>
              ) : null}
            </div>
          ) : (
            <div className="stack-md">
              <TextField
                label={t('adminImport.localPathLabel')}
                placeholder={t('adminImport.localPathPlaceholder')}
                helperText={t('adminImport.localPathHelp')}
                value={localPath}
                onChange={(e) => setLocalPath(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !scanning) {
                    void handleLocalScan()
                  }
                }}
              />
              <div className="row">
                <Button
                  variant="contained"
                  loading={scanning}
                  startIcon={<Icon icon={databaseIcon} size={16} />}
                  onClick={() => void handleLocalScan()}
                >
                  {scanning ? t('adminImport.scanning') : t('adminImport.scanBtn')}
                </Button>
              </div>
            </div>
          )}

          {scanError ? (
            <div className="import-notice import-notice--danger" role="alert">
              {scanError}
            </div>
          ) : null}
        </Card>
      ) : null}

      {/* ========================= 步骤 2：预览与勾选 ========================= */}
      {step === 'preview' && manifest ? (
        <div className="stack-lg">
          {/* 顶部统计条 */}
          <div className="import-metrics">
            <div className="import-metric">
              <span className="import-metric__label">{t('adminImport.tabRepos')}</span>
              <span className="import-metric__value">{manifest.counts.repositories}</span>
              <span className="import-metric__sub">
                {formatBytes(manifest.counts.gitTotalBytes)} · {t('adminImport.statSkipped')}{' '}
                {manifest.counts.reposExisting}
              </span>
            </div>
            <div className="import-metric">
              <span className="import-metric__label">{t('adminImport.tabGroups')}</span>
              <span className="import-metric__value">{manifest.counts.groups}</span>
              <span className="import-metric__sub">
                {t('adminImport.statSkipped')} {manifest.counts.groupsExisting}
              </span>
            </div>
            <div className="import-metric">
              <span className="import-metric__label">{t('adminImport.tabUsers')}</span>
              <span className="import-metric__value">{manifest.counts.users}</span>
              <span className="import-metric__sub">
                {t('adminImport.statSkipped')} {manifest.counts.usersExisting}
              </span>
            </div>
            <div className="import-metric">
              <span className="import-metric__label">{t('adminImport.catMergeRequests')}</span>
              <span className="import-metric__value">{manifest.counts.mergeRequests}</span>
              <span className="import-metric__sub">
                {t('adminImport.catActivities')} {manifest.counts.activities}
              </span>
            </div>
          </div>

          <div className="import-notice">
            <div className="row flex-between">
              <span>{t('adminImport.conflictNote')}</span>
              <Tag tone="info">{dbSourceLabel(manifest.dbSource)}</Tag>
            </div>
          </div>

          {manifest.warnings.length > 0 ? (
            <div className="import-notice import-notice--warn">
              {manifest.warnings.map((w, idx) => (
                <div key={idx}>{w}</div>
              ))}
            </div>
          ) : null}

          <Card className="stack-md">
            <div className="import-table-toolbar">
              <Tabs
                items={[
                  { key: 'repos', label: t('adminImport.tabRepos'), count: manifest.counts.repositories },
                  { key: 'groups', label: t('adminImport.tabGroups'), count: manifest.counts.groups },
                  { key: 'users', label: t('adminImport.tabUsers'), count: manifest.counts.users },
                ]}
                value={previewTab}
                onChange={(next) => {
                  setPreviewTab(next)
                  setSearchKeyword('')
                }}
              />
              <div className="row">
                <TextField
                  placeholder={t('label.search')}
                  value={searchKeyword}
                  onChange={(e) => setSearchKeyword(e.target.value)}
                />
                <Button
                  size="sm"
                  onClick={() => {
                    if (previewTab === 'repos') {
                      setSelectedRepos(new Set(manifest.repositories.map((r) => r.key)))
                    } else if (previewTab === 'groups') {
                      setSelectedGroups(new Set(manifest.groups.map((g) => g.key)))
                    } else {
                      setSelectedUsers(new Set(manifest.users.map((u) => u.key)))
                    }
                  }}
                >
                  {t('adminImport.selectAll')}
                </Button>
                <Button
                  size="sm"
                  onClick={() => {
                    if (previewTab === 'repos') {
                      setSelectedRepos(new Set(manifest.repositories.filter((r) => !r.exists).map((r) => r.key)))
                    } else if (previewTab === 'groups') {
                      setSelectedGroups(new Set(manifest.groups.filter((g) => !g.exists).map((g) => g.key)))
                    } else {
                      setSelectedUsers(new Set(manifest.users.filter((u) => !u.exists).map((u) => u.key)))
                    }
                  }}
                >
                  {t('adminImport.selectNewOnly')}
                </Button>
                <Button
                  size="sm"
                  onClick={() => {
                    if (previewTab === 'repos') setSelectedRepos(new Set())
                    else if (previewTab === 'groups') setSelectedGroups(new Set())
                    else setSelectedUsers(new Set())
                  }}
                >
                  {t('adminImport.clearSelection')}
                </Button>
              </div>
            </div>

            {/* 仓库列表 */}
            {previewTab === 'repos' ? (
              <div className="import-table-scroll">
                <table className="import-table">
                  <thead>
                    <tr>
                      <th className="import-table__check" />
                      <th>{t('label.repository')}</th>
                      <th>{t('label.group')}</th>
                      <th>{t('repo.defaultBranch')}</th>
                      <th>Git</th>
                      <th>{t('label.createdAt')}</th>
                      <th>{t('label.status')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredRepos.map((repo) => (
                      <tr key={repo.key}>
                        <td>
                          <Checkbox
                            checked={selectedRepos.has(repo.key)}
                            onChange={() => setSelectedRepos((prev) => toggleInSet(prev, repo.key))}
                          />
                        </td>
                        <td>
                          <div>{repo.displayName || repo.name}</div>
                          <div className="muted import-table__mono">{repo.name}</div>
                        </td>
                        <td className="import-table__mono">{repo.groupName || '—'}</td>
                        <td className="import-table__mono">{repo.defaultBranch || '—'}</td>
                        <td className="import-table__mono">
                          {repo.hasGitData ? (
                            formatBytes(repo.gitSizeBytes)
                          ) : (
                            <Tag tone="warning">{t('adminImport.gitMissing')}</Tag>
                          )}
                        </td>
                        <td>
                          <FormattedTime timestamp={repo.created} />
                        </td>
                        <td>
                          {repo.exists ? (
                            <Tag tone="default">{t('adminImport.statusExists')}</Tag>
                          ) : (
                            <Tag tone="success">{t('adminImport.statusNew')}</Tag>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : null}

            {/* 仓库组列表 */}
            {previewTab === 'groups' ? (
              <div className="import-table-scroll">
                <table className="import-table">
                  <thead>
                    <tr>
                      <th className="import-table__check" />
                      <th>{t('label.group')}</th>
                      <th>{t('label.repository_pl')}</th>
                      <th>{t('label.creator')}</th>
                      <th>{t('label.createdAt')}</th>
                      <th>{t('label.status')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredGroups.map((group) => (
                      <tr key={group.key}>
                        <td>
                          <Checkbox
                            checked={selectedGroups.has(group.key)}
                            onChange={() => setSelectedGroups((prev) => toggleInSet(prev, group.key))}
                          />
                        </td>
                        <td>
                          <div>{group.displayName || group.name}</div>
                          <div className="muted import-table__mono">/{group.name}</div>
                        </td>
                        <td className="import-table__mono">{group.repoCount}</td>
                        <td>{group.ownerName || '—'}</td>
                        <td>
                          <FormattedTime timestamp={group.created} />
                        </td>
                        <td>
                          {group.exists ? (
                            <Tag tone="default">{t('adminImport.statusExists')}</Tag>
                          ) : (
                            <Tag tone="success">{t('adminImport.statusNew')}</Tag>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : null}

            {/* 用户列表 */}
            {previewTab === 'users' ? (
              <div className="import-table-scroll">
                <table className="import-table">
                  <thead>
                    <tr>
                      <th className="import-table__check" />
                      <th>{t('label.userName')}</th>
                      <th>{t('label.email')}</th>
                      <th>{t('label.role')}</th>
                      <th>{t('label.createdAt')}</th>
                      <th>{t('label.status')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredUsers.map((user) => (
                      <tr key={user.key}>
                        <td>
                          <Checkbox
                            checked={selectedUsers.has(user.key)}
                            onChange={() => setSelectedUsers((prev) => toggleInSet(prev, user.key))}
                          />
                        </td>
                        <td>{user.name}</td>
                        <td className="import-table__mono">{user.email}</td>
                        <td>
                          {user.admin ? (
                            <Tag tone="info">{t('label.administrator')}</Tag>
                          ) : (
                            <Tag tone="default">{t('label.normal')}</Tag>
                          )}
                        </td>
                        <td>
                          <FormattedTime timestamp={user.created} />
                        </td>
                        <td>
                          {user.exists ? (
                            <Tag tone="default">{t('adminImport.statusExists')}</Tag>
                          ) : (
                            <Tag tone="success">{t('adminImport.statusNew')}</Tag>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : null}

            {/* 附加数据勾选项 */}
            <SectionCard title={t('adminImport.extrasTitle')}>
              <div className="import-extras-grid">
                <Checkbox
                  checked={includeMembers}
                  onChange={(e) => setIncludeMembers(e.target.checked)}
                  label={t('adminImport.optMembers', {
                    n: manifest.counts.groupMembers + manifest.counts.repoMembers,
                  })}
                />
                <Checkbox
                  checked={includeMergeRequests}
                  onChange={(e) => setIncludeMergeRequests(e.target.checked)}
                  label={t('adminImport.optMRs', { n: manifest.counts.mergeRequests })}
                />
                <Checkbox
                  checked={includeProtectedBranches}
                  onChange={(e) => setIncludeProtectedBranches(e.target.checked)}
                  label={t('adminImport.optProtectedBranches', { n: manifest.counts.protectedBranches })}
                />
                <Checkbox
                  checked={includeWebhooks}
                  onChange={(e) => setIncludeWebhooks(e.target.checked)}
                  label={t('adminImport.optWebhooks', { n: manifest.counts.webhooks })}
                />
                <Checkbox
                  checked={includeActivities}
                  onChange={(e) => setIncludeActivities(e.target.checked)}
                  label={t('adminImport.optActivities', { n: manifest.counts.activities })}
                />
                <Checkbox
                  checked={includeSSHKeys}
                  onChange={(e) => setIncludeSSHKeys(e.target.checked)}
                  label={t('adminImport.optSSHKeys', { n: manifest.counts.sshKeys })}
                />
                <Checkbox
                  checked={includeAvatars}
                  onChange={(e) => setIncludeAvatars(e.target.checked)}
                  label={t('adminImport.optAvatars', { n: manifest.counts.avatars })}
                />
              </div>
            </SectionCard>

            <div className="import-footer-bar">
              <Button variant="outlined" onClick={handleReset}>{t('adminImport.reselect')}</Button>
              <Button
                variant="contained"
                startIcon={<Icon icon={uploadIcon} size={16} />}
                onClick={() => void handleStartImport()}
              >
                {selectedRepos.size > 0
                  ? t('adminImport.startBtn', { n: selectedRepos.size })
                  : t('adminImport.startBtnGeneric')}
              </Button>
            </div>
          </Card>
        </div>
      ) : null}

      {/* ========================= 步骤 3：实时进度与结果 ========================= */}
      {step === 'progress' ? (
        <div className="stack-lg">
          {/* 阶段 A：浏览器分片上传进度（仅浏览器选择文件夹模式） */}
          {uploadProgress ? (
            <div className="import-progress-box">
              <div className="import-progress-head">
                <div className="stack-xs">
                  <strong>{t('adminImport.uploadingStage')}</strong>
                  <span className="muted import-table__mono">
                    {t('adminImport.uploadingDetail', {
                      s: `${formatBytes(uploadProgress.uploadedBytes)} / ${formatBytes(uploadProgress.totalBytes)} (${uploadProgress.uploadedFiles}/${uploadProgress.totalFiles})`,
                      n: uploadProgress.percent,
                    })}
                  </span>
                </div>
                <span className="import-progress-percent">{uploadProgress.percent}%</span>
              </div>
              <div className="import-progress-track">
                <div className="import-progress-bar" style={{ width: `${uploadProgress.percent}%` }} />
              </div>
              <div className="muted import-table__mono">{uploadProgress.currentFile}</div>
            </div>
          ) : null}

          {/* 阶段 B：服务端数据库与 Git 仓库导入进度 */}
          {job ? (
            <div className="import-progress-box">
              <div className="import-progress-head">
                <div className="row">
                  {job.state === 'done' ? <Icon icon={checkCircleIcon} size={20} /> : null}
                  {job.state === 'failed' ? <Icon icon={warningCircleIcon} size={20} /> : null}
                  <div className="stack-xs">
                    <strong>{phaseLabel(job.phase)}</strong>
                    <span className="muted">{job.currentItem}</span>
                  </div>
                </div>
                <span className="import-progress-percent">{job.percent}%</span>
              </div>
              <div className="import-progress-track">
                <div
                  className={`import-progress-bar${job.state === 'done' ? ' import-progress-bar--done' : ''}${job.state === 'failed' ? ' import-progress-bar--failed' : ''}`}
                  style={{ width: `${job.percent}%` }}
                />
              </div>

              {job.error ? (
                <div className="import-notice import-notice--danger" role="alert">
                  {job.error}
                </div>
              ) : null}
            </div>
          ) : null}

          {/* 分类统计卡片 */}
          {job && Object.keys(job.stats).length > 0 ? (
            <div className="import-stats-grid">
              {STAT_LABEL_KEYS.filter(({ key }) => job.stats[key]).map(({ key, labelKey }) => {
                const st = job.stats[key]
                return (
                  <div key={key} className="import-stat-card">
                    <span className="import-stat-card__title">{t(labelKey)}</span>
                    <div className="import-stat-card__nums">
                      <span className="import-stat-num--ok">
                        {t('adminImport.statImported')} {st.imported}
                      </span>
                      <span className="import-stat-num--skip">
                        {t('adminImport.statSkipped')} {st.skipped}
                      </span>
                      {st.failed > 0 ? (
                        <span className="import-stat-num--fail">
                          {t('adminImport.statFailed')} {st.failed}
                        </span>
                      ) : null}
                    </div>
                  </div>
                )
              })}
            </div>
          ) : null}

          {/* 实时执行日志 */}
          {job && job.logs.length > 0 ? (
            <SectionCard title={t('adminImport.logsTitle')}>
              <div ref={logBoxRef} className="import-log-panel">
                {job.logs.map((entry, idx) => (
                  <div
                    key={idx}
                    className={`import-log-line${entry.level === 'warn' ? ' import-log-line--warn' : ''}${entry.level === 'error' ? ' import-log-line--error' : ''}`}
                  >
                    <span className="import-log-line__time">{entry.time || '--:--:--'}</span>
                    <span className="import-log-line__msg">{entry.message}</span>
                  </div>
                ))}
              </div>
            </SectionCard>
          ) : null}

          {/* 底部操作栏 */}
          <div className="import-footer-bar">
            {running ? (
              <Button variant="contained" tone="danger" onClick={() => void handleCancel()}>
                {t('adminImport.cancelBtn')}
              </Button>
            ) : (
              <div className="row">
                <Button variant="outlined" onClick={handleReset}>{t('adminImport.importAgain')}</Button>
                <Button variant="contained" onClick={() => navigate('/admin/repositories')}>
                  {t('adminImport.goRepos')}
                </Button>
                <Button variant="outlined" onClick={() => navigate('/admin/groups')}>{t('adminImport.goGroups')}</Button>
                <Button variant="outlined" onClick={() => navigate('/admin/users')}>{t('adminImport.goUsers')}</Button>
              </div>
            )}
          </div>
        </div>
      ) : null}
    </div>
  )
}
