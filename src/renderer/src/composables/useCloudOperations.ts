import { ref, type Ref } from 'vue'

import type {
  BucketInfo,
  ObjectDetails,
  ObjectInfo,
  PermissionProbeItem,
  RamAccessKey,
  RamUser
} from '../../../shared/types'
import type { ConfirmationRequest } from './useConfirmation'
import { t } from '../i18n'

type RunTask = <T>(task: () => Promise<T>) => Promise<T | undefined>

export function useCloudOperations(options: {
  runCloudTask: RunTask
  requestConfirmation: (request: ConfirmationRequest) => void
  getBucket: () => BucketInfo | null
  getSelectedObjects: () => ObjectInfo[]
  ramForm: { ramUserName: string; ramDisplayName: string; ramComments: string }
  setModal: (modal: 'details' | 'ram-users' | 'ram-user' | 'ram-keys' | null) => void
  runChange: (task: () => Promise<void>) => Promise<boolean | undefined>
  setError: (message: string) => void
}): {
  ramUsers: Ref<RamUser[]>
  ramAccessKeys: Ref<RamAccessKey[]>
  activeRamUser: Ref<RamUser | null>
  createdAccessKey: Ref<RamAccessKey | null>
  creatingAccessKey: Ref<boolean>
  objectDetails: Ref<ObjectDetails | null>
  permissionResults: Ref<PermissionProbeItem[]>
  permissionChecking: Ref<boolean>
  resetCloudOperations: () => void
  showDetails: () => Promise<void>
  openRamUsers: () => Promise<void>
  editRamUser: (user?: RamUser) => void
  saveRamUser: () => Promise<void>
  removeRamUser: (user: RamUser) => void
  openRamKeys: (user: RamUser) => Promise<void>
  createRamAccessKey: () => Promise<void>
  removeRamAccessKey: (key: RamAccessKey) => void
  checkPermissions: () => Promise<void>
} {
  const ramUsers = ref<RamUser[]>([])
  const ramAccessKeys = ref<RamAccessKey[]>([])
  const activeRamUser = ref<RamUser | null>(null)
  let keyRequest = 0
  const creatingAccessKey = ref(false)
  const createdAccessKey = ref<RamAccessKey | null>(null)
  const objectDetails = ref<ObjectDetails | null>(null)
  const permissionResults = ref<PermissionProbeItem[]>([])
  const permissionChecking = ref(false)
  let permissionProbeGeneration = 0
  let accountGeneration = 0

  function resetCloudOperations(): void {
    accountGeneration += 1
    keyRequest += 1
    creatingAccessKey.value = false
    ramUsers.value = []
    ramAccessKeys.value = []
    activeRamUser.value = null
    createdAccessKey.value = null
    objectDetails.value = null
    permissionProbeGeneration += 1
    permissionResults.value = []
    permissionChecking.value = false
  }

  async function showDetails(): Promise<void> {
    const generation = accountGeneration
    const bucket = options.getBucket()
    const selected = options.getSelectedObjects()
    if (!bucket || selected.length !== 1) return
    const result = await options.runCloudTask(() =>
      window.ossBrowser.objects.details(bucket.name, selected[0].name)
    )
    if (!result || generation !== accountGeneration) return
    objectDetails.value = result
    options.setModal('details')
  }

  async function openRamUsers(): Promise<void> {
    const generation = accountGeneration
    const result = await options.runCloudTask(() => window.ossBrowser.ram.listUsers())
    if (!result || generation !== accountGeneration) return
    ramUsers.value = result
    options.setModal('ram-users')
  }

  function editRamUser(user?: RamUser): void {
    activeRamUser.value = user || null
    options.ramForm.ramUserName = user?.userName || ''
    options.ramForm.ramDisplayName = user?.displayName || ''
    options.ramForm.ramComments = user?.comments || ''
    options.setModal('ram-user')
  }

  async function saveRamUser(): Promise<void> {
    const generation = accountGeneration
    const done = await options.runChange(() =>
      window.ossBrowser.ram.saveUser(
        options.ramForm.ramUserName,
        options.ramForm.ramDisplayName,
        options.ramForm.ramComments,
        activeRamUser.value?.userName
      )
    )
    if (generation !== accountGeneration || !done) return
    await openRamUsers()
  }

  function removeRamUser(user: RamUser): void {
    const generation = accountGeneration
    options.requestConfirmation({
      title: t('删除 RAM 用户'),
      description: t('确定删除 RAM 用户「{name}」及其 AccessKey 吗？', { name: user.userName }),
      confirmLabel: t('删除'),
      destructive: true,
      action: async () => {
        if (generation !== accountGeneration) return
        await performRemoveRamUser(user)
      }
    })
  }

  async function performRemoveRamUser(user: RamUser): Promise<void> {
    const generation = accountGeneration
    const done = await options.runChange(() => window.ossBrowser.ram.removeUser(user.userName))
    if (generation !== accountGeneration || !done) return
    await openRamUsers()
  }

  async function openRamKeys(user: RamUser): Promise<void> {
    const request = ++keyRequest
    const result = await options.runCloudTask(() =>
      window.ossBrowser.ram.listAccessKeys(user.userName)
    )
    if (!result || request !== keyRequest) return
    activeRamUser.value = user
    ramAccessKeys.value = result
    createdAccessKey.value = null
    options.setModal('ram-keys')
  }

  async function createRamAccessKey(): Promise<void> {
    if (!activeRamUser.value || creatingAccessKey.value) return
    const generation = accountGeneration
    const user = activeRamUser.value
    creatingAccessKey.value = true
    try {
      const result = await options.runCloudTask(() =>
        window.ossBrowser.ram.createAccessKey(user.userName)
      )
      if (
        !result ||
        generation !== accountGeneration ||
        activeRamUser.value?.userName !== user.userName
      )
        return
      createdAccessKey.value = result
      const keys = await options.runCloudTask(() =>
        window.ossBrowser.ram.listAccessKeys(user.userName)
      )
      if (
        keys &&
        generation === accountGeneration &&
        activeRamUser.value?.userName === user.userName
      )
        ramAccessKeys.value = keys
    } finally {
      if (generation === accountGeneration) creatingAccessKey.value = false
    }
  }

  function removeRamAccessKey(key: RamAccessKey): void {
    const user = activeRamUser.value
    if (!user) return
    const generation = accountGeneration
    options.requestConfirmation({
      title: t('删除 AccessKey'),
      description: t('确定删除 AccessKey「{name}」吗？删除后无法恢复。', {
        name: key.accessKeyId
      }),
      confirmLabel: t('删除'),
      destructive: true,
      action: async () => {
        if (generation !== accountGeneration) return
        if (activeRamUser.value === user) await performRemoveRamAccessKey(key)
      }
    })
  }

  async function performRemoveRamAccessKey(key: RamAccessKey): Promise<void> {
    if (!activeRamUser.value) return
    const generation = accountGeneration
    const user = activeRamUser.value
    const done = await options.runChange(() =>
      window.ossBrowser.ram.removeAccessKey(user.userName, key.accessKeyId)
    )
    if (generation !== accountGeneration || !done) return
    await openRamKeys(user)
  }

  async function checkPermissions(): Promise<void> {
    const generation = ++permissionProbeGeneration
    permissionChecking.value = true
    options.setError('')
    try {
      const results = await window.ossBrowser.auth.probePermissions()
      if (generation === permissionProbeGeneration) permissionResults.value = results
    } catch (error) {
      if (generation === permissionProbeGeneration)
        options.setError(error instanceof Error ? error.message : String(error))
    } finally {
      if (generation === permissionProbeGeneration) permissionChecking.value = false
    }
  }

  return {
    ramUsers,
    ramAccessKeys,
    activeRamUser,
    createdAccessKey,
    creatingAccessKey,
    objectDetails,
    permissionResults,
    permissionChecking,
    resetCloudOperations,
    showDetails,
    openRamUsers,
    editRamUser,
    saveRamUser,
    removeRamUser,
    openRamKeys,
    createRamAccessKey,
    removeRamAccessKey,
    checkPermissions
  }
}
