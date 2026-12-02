import { useEffect, useMemo, useState } from 'react'
import { useNavigate } from 'react-router'

import { createTag } from '@/api/repository'
import { Button } from '@/components/unit/Button'
import { Form, FormActions, FormGrid, FormItem } from '@/components/unit/Form'
import { SelectField } from '@/components/unit/SelectField'
import { TextareaField, TextField } from '@/components/unit/TextField'
import { useToast } from '@/components/unit/Toast'
import { useRepository } from '@/features/repository/RepositoryProvider'
import { useT } from '@/i18n'


/**
 * 新建标签（`/{组}/{仓库}/tags/new`）。
 *
 * 默认预选仓库 `defaultBranch` 为创建起点，并在创建成功后刷新仓库上下文缓存。
 */
export default function CreateTag() {
  const t = useT()
  const toast = useToast()
  const navigate = useNavigate()
  const { summary, config, refresh } = useRepository()

  const [name, setName] = useState('')
  const [origin, setOrigin] = useState('')
  const [description, setDescription] = useState('')
  const [nameError, setNameError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)

  const originOptions = useMemo(() => {
    const branchOpts = (config?.branches ?? []).map((branch) => ({
      value: branch.name,
      label: branch.name,
      description: t('label.branch'),
    }))
    const tagOpts = (config?.tags ?? []).map((tag) => ({
      value: tag.name,
      label: tag.name,
      description: t('label.tag'),
    }))
    return [...branchOpts, ...tagOpts]
  }, [config?.branches, config?.tags, t])

  useEffect(() => {
    if (origin || originOptions.length === 0) {
      return
    }
    const preferred = config?.repository.defaultBranch || originOptions[0].value
    setOrigin(preferred)
  }, [config?.repository.defaultBranch, origin, originOptions])

  const base = `/${config?.group.name}/${config?.repository.name}`

  const submit = async () => {
    if (!summary) {
      return
    }
    const trimmed = name.trim()
    if (!trimmed) {
      setNameError(t('message.error._S_empty', { s: t('label.tagName') }))
      return
    }
    if (!origin) {
      toast.error(t('label.createOrigin'))
      return
    }
    setNameError(null)
    setSaving(true)
    try {
      await createTag(summary.id, trimmed, origin, description)
      refresh()
      toast.success(t('message.addSuccess'))
      navigate(`${base}/tags`)
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t('base_error_message'))
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="page">
      <div className="repo-form-sheet">
        <div className="repo-form-sheet__head">
          <h2 className="section__title">{t('label.newTag')}</h2>
          <p className="repo-form-sheet__desc">{t('label.choseCreateOrigin')}</p>
        </div>
        <Form onSubmit={submit}>
          <FormGrid>
            <FormItem label={t('label.tagName')} required error={nameError}>
              <TextField
                value={name}
                onChange={(event) => {
                  setName(event.target.value)
                  setNameError(null)
                }}
                placeholder="v1.0.0"
              />
            </FormItem>
            <FormItem label={t('label.createOrigin')} required>
              <SelectField
                options={originOptions}
                value={origin}
                onChange={(event) => setOrigin(event.target.value)}
              />
            </FormItem>
          </FormGrid>
          <FormItem label={t('label.tagDescription')}>
            <TextareaField
              value={description}
              onChange={(event) => setDescription(event.target.value)}
              rows={4}
            />
          </FormItem>
          <FormActions>
            <Button variant="contained" type="submit" loading={saving}>
              {t('label.newTag')}
            </Button>
            <Button variant="outlined" type="button" onClick={() => navigate(`${base}/tags`)}>
              {t('label.cancel')}
            </Button>
          </FormActions>
        </Form>
      </div>
    </div>
  )
}
