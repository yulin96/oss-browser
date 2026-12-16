import type {
  AppLocale,
  FloatingUploadRequest,
  FloatingUploadState,
  FloatingUploadTarget,
  FloatingWindowPosition,
  TransferItem
} from '../shared/types'
import { translate } from '../shared/i18n'
import { FloatingUploadStore } from './floating-upload-store'
import type { OssService } from './oss-service'
import { emit, native } from './bridge'

export class FloatingUploadManager {
  private accountId: string | null = null
  private accountGeneration = 0
  private activeBatchId: string | null = null
  private readonly transferItems = new Map<string, TransferItem>()
  private pendingRequest: FloatingUploadRequest | null = null
  private pendingPreparationId: string | null = null
  private resetTimer: NodeJS.Timeout | undefined
  private resizeSequence = 0
  private expansionTarget = false
  private state: FloatingUploadState = {
    locale: 'zh-CN',
    visible: false,
    expanded: false,
    dockSide: 'right',
    status: 'idle',
    progress: 0,
    completed: 0,
    total: 0
  }

  constructor(
    private readonly oss: OssService,
    private readonly store: FloatingUploadStore
  ) {}

  getState(): FloatingUploadState {
    return { ...this.state, target: this.state.target ? { ...this.state.target } : undefined }
  }

  setLocale(locale: AppLocale): void {
    this.state.locale = locale
    if (this.state.visible) void native('tray', this.labels()).catch(() => {})
    this.emitState()
  }

  async setAccount(accountId: string | null): Promise<void> {
    const generation = ++this.accountGeneration
    if (this.resetTimer) clearTimeout(this.resetTimer)
    this.resetTimer = undefined
    this.accountId = accountId
    this.resizeSequence++
    this.expansionTarget = false
    if (this.state.visible) await native('hide-floating')
    if (generation !== this.accountGeneration) return
    this.pendingRequest = null
    if (this.pendingPreparationId) this.oss.discardUploadPreparation(this.pendingPreparationId)
    this.pendingPreparationId = null
    this.activeBatchId = null
    this.transferItems.clear()
    this.state = {
      locale: this.state.locale,
      visible: false,
      expanded: false,
      dockSide: 'right',
      status: 'idle',
      progress: 0,
      completed: 0,
      total: 0
    }
    if (!accountId) {
      this.emitState()
      return
    }
    const settings = await this.store.get(accountId)
    if (generation !== this.accountGeneration) return
    this.state.target = settings.target
    if (settings.enabled && settings.target) await this.show(settings.position)
    else this.emitState()
  }

  async toggle(suggestedTarget?: FloatingUploadTarget): Promise<FloatingUploadState> {
    const generation = this.accountGeneration
    if (this.state.visible) {
      await this.close()
      return this.getState()
    }
    this.assertAccount()
    const settings = await this.store.get(this.accountId!)
    if (generation !== this.accountGeneration) return this.getState()
    if (suggestedTarget) {
      await this.setTarget(suggestedTarget)
    } else if (!settings.target) {
      throw new Error('请先进入一个 Bucket 目录')
    } else {
      this.state.target = settings.target
    }
    if (generation !== this.accountGeneration) return this.getState()
    await this.store.update(this.accountId!, { enabled: true })
    if (generation !== this.accountGeneration) return this.getState()
    await this.show(settings.position)
    return this.getState()
  }

  async setTarget(target: FloatingUploadTarget): Promise<FloatingUploadState> {
    this.assertTarget(target)
    this.state.target = { ...target, prefix: this.normalizePrefix(target.prefix) }
    await this.store.update(target.accountId, { target: this.state.target })
    this.emitState()
    return this.getState()
  }

  async close(): Promise<void> {
    const generation = this.accountGeneration
    if (this.accountId) await this.store.update(this.accountId, { enabled: false })
    if (generation !== this.accountGeneration) return
    this.resizeSequence++
    this.expansionTarget = false
    if (this.state.visible) await native('hide-floating')
    if (generation !== this.accountGeneration) return
    this.state.visible = false
    this.state.expanded = false
    this.emitState()
  }

  private labels(): string[] {
    return ['设为当前目录', '显示主窗口', '显示悬浮上传', '关闭悬浮上传', '退出 OSS Browser'].map(
      (label) => translate(this.state.locale, label)
    )
  }

  showMenu(target?: FloatingUploadTarget): Promise<void> {
    if (target) this.assertTarget(target)
    return native('menu', { labels: this.labels(), target })
  }

  async setExpanded(expanded: boolean, duration: number): Promise<void> {
    if (!this.state.visible || this.expansionTarget === expanded) return
    this.expansionTarget = expanded
    const sequence = ++this.resizeSequence
    if (expanded) await native('resize-floating', { expanded, side: this.state.dockSide })
    if (sequence !== this.resizeSequence) return
    this.state.expanded = expanded
    this.emitState()
    if (!expanded) {
      if (duration > 0)
        await new Promise((resolve) => setTimeout(resolve, Math.min(duration, 1000)))
      if (sequence === this.resizeSequence)
        await native('resize-floating', { expanded, side: this.state.dockSide })
    }
  }

  async finishMove(): Promise<void> {
    const generation = this.accountGeneration
    const { side, position } = await native<{
      side: 'left' | 'right'
      position: FloatingWindowPosition
    }>('dock')
    if (!this.accountId || generation !== this.accountGeneration) return
    this.state.dockSide = side
    await this.store.update(this.accountId, { position })
    this.emitState()
  }

  async upload(paths: string[]): Promise<void> {
    const generation = this.accountGeneration
    const target = this.state.target
    if (!target || !paths.length) return
    if (
      this.state.status === 'checking' ||
      this.state.status === 'waiting' ||
      this.state.status === 'uploading'
    ) {
      throw new Error('已有悬浮上传任务正在处理')
    }
    this.setStatus('checking', '正在检查上传内容')
    try {
      const policy = this.oss.getUploadConflictPolicy()
      let skipNames: string[] = []
      let preparationId: string | undefined
      if (policy !== 'replace') {
        const preparation = await this.oss.findUploadConflicts(target.bucket, target.prefix, paths)
        if (generation !== this.accountGeneration) {
          this.oss.discardUploadPreparation(preparation.id)
          return
        }
        preparationId = preparation.id
        const conflicts = preparation.conflicts
        if (policy === 'skip') skipNames = conflicts.map((item) => item.name)
        else if (conflicts.length) {
          this.pendingRequest = { target, paths, conflicts }
          this.pendingPreparationId = preparationId
          this.setStatus('waiting', '请在主窗口确认同名文件')
          emit('floating-upload:request', this.pendingRequest)
          return
        }
      }
      await this.performUpload(target, paths, skipNames, preparationId)
    } catch (error) {
      if (generation !== this.accountGeneration) return
      this.setStatus('error', error instanceof Error ? error.message : String(error))
      throw error
    }
  }

  async resolveRequest(skipNames: string[] | null): Promise<void> {
    const request = this.pendingRequest
    const preparationId = this.pendingPreparationId
    this.pendingRequest = null
    this.pendingPreparationId = null
    if (!request) return
    if (skipNames === null) {
      if (preparationId) this.oss.discardUploadPreparation(preparationId)
      this.setStatus('idle')
      return
    }
    await this.performUpload(request.target, request.paths, skipNames, preparationId || undefined)
  }

  handleTransfer(item: TransferItem): void {
    if (!this.activeBatchId || item.batchId !== this.activeBatchId) return
    if (item.status === 'running') this.transferItems.set(item.id, item)
    else this.transferItems.delete(item.id)
    const total = item.batchTotal
    const completed = item.batchDone
    let runningProgress = 0
    for (const active of this.transferItems.values()) runningProgress += active.progress
    const progress = total ? Math.min(1, (completed + runningProgress) / total) : 0
    this.state.total = total
    this.state.completed = completed
    this.state.progress = progress
    this.emitState()
  }

  private async performUpload(
    target: FloatingUploadTarget,
    paths: string[],
    skipNames: string[],
    preparationId?: string
  ): Promise<void> {
    const generation = this.accountGeneration
    this.activeBatchId = null
    this.transferItems.clear()
    this.state.total = paths.length
    this.state.completed = 0
    this.state.progress = 0
    this.setStatus('uploading', '正在上传')
    try {
      const completed = await this.oss.upload(
        target.bucket,
        target.prefix,
        paths,
        { skipNames, preparationId },
        (batchId) => {
          this.activeBatchId = batchId
        }
      )
      if (generation !== this.accountGeneration) return
      this.state.progress = completed ? 1 : this.state.progress
      this.state.completed = completed ? this.state.total : this.state.completed
      this.setStatus(
        completed ? 'success' : 'error',
        completed ? '上传完成' : '部分文件上传失败，请查看传输任务。'
      )
    } catch (error) {
      if (generation !== this.accountGeneration) return
      this.setStatus('error', error instanceof Error ? error.message : String(error))
      throw error
    } finally {
      if (generation === this.accountGeneration) {
        this.activeBatchId = null
        this.transferItems.clear()
      }
    }
  }

  private async show(position?: FloatingWindowPosition): Promise<void> {
    if (!this.state.target) return
    const generation = this.accountGeneration
    const side = await native<'left' | 'right'>('show-floating', {
      position,
      labels: this.labels()
    })
    if (generation !== this.accountGeneration) return
    this.state.dockSide = side
    this.state.visible = true
    this.emitState()
  }

  private setStatus(status: FloatingUploadState['status'], message?: string): void {
    if (this.resetTimer) clearTimeout(this.resetTimer)
    this.state.status = status
    this.state.message = message
    this.emitState()
    if (status === 'success') {
      this.resetTimer = setTimeout(() => this.setStatus('idle'), 1800)
    }
  }

  private emitState(): void {
    emit('floating-upload:state', this.getState())
  }

  private assertAccount(): void {
    if (!this.accountId) throw new Error('请先登录')
  }

  private assertTarget(target: FloatingUploadTarget): void {
    this.assertAccount()
    if (target.accountId !== this.accountId) throw new Error('悬浮上传目标与当前账号不一致')
    if (!target.bucket) throw new Error('请选择上传 Bucket')
  }

  private normalizePrefix(prefix: string): string {
    if (!prefix) return ''
    return `${prefix.replace(/^\/+|\/+$/g, '')}/`
  }
}
