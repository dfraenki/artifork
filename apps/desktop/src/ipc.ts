import type { DesktopFileActions } from '@artifork/client-ui-file-actions/types'
/** Typed preload operations exposed only by the Electron shell. */

import type { DesktopKeyboardApi, DesktopShortcutsApi } from '@artifork/client-shortcuts/protocol'
import type { IpcMainInvokeEvent } from 'electron'
import type { DesktopBrowserBridge } from '@artifork/client-ui-sidebar-browser/types'
import type { DesktopFileDrag } from '@artifork/util-file-drag'

/** IPC channel names kept private to the desktop application bundle. */
export const DESKTOP_IPC = {
  fileSave: 'artifork-desktop:file-save',
  clipboardImageRead: 'artifork-desktop:clipboard-image-read',
  shortcutsInput: 'artifork-desktop:shortcuts-input',
  shortcutsCloseWindow: 'artifork-desktop:shortcuts-close-window',
  shortcutsGet: 'artifork-desktop:shortcuts-get',
  shortcutsEdit: 'artifork-desktop:shortcuts-edit',
  shortcutsChanged: 'artifork-desktop:shortcuts-changed',
  shortcutsRecording: 'artifork-desktop:shortcuts-recording',
  boot: 'artifork-desktop:boot',
  enterWorkspace: 'artifork-desktop:enter-workspace',
  onboardingActive: 'artifork-desktop:onboarding-active',
  onboardingApiKey: 'artifork-desktop:onboarding-api-key',
  bootFailed: 'artifork-desktop:boot-failed',
  browserAcquire: 'artifork-desktop:browser-acquire',
  browserRelease: 'artifork-desktop:browser-release',
  browserOpenRequested: 'artifork-desktop:browser-open-requested',
  directoryPick: 'artifork-desktop:directory-pick',
  fileDragPrepare: 'artifork-desktop:file-drag-prepare',
  fileDragCancel: 'artifork-desktop:file-drag-cancel',
  fileDragStart: 'artifork-desktop:file-drag-start',
  fileDragRelease: 'artifork-desktop:file-drag-release',
  deviceInfo: 'artifork-desktop:device-info',
  localeBootstrap: 'artifork-desktop:locale-bootstrap',
  localeChanged: 'artifork-desktop:locale-changed',
  updatesStatus: 'artifork-desktop:updates-status',
  updatesOpen: 'artifork-desktop:updates-open',
  updatesPresentation: 'artifork-desktop:updates-presentation',
  nativeThemeSet: 'artifork-desktop:native-theme-set',
  windowFullscreen: 'artifork-desktop:window-fullscreen',
  windowsAppearance: 'artifork-desktop:windows-appearance',
  windowsMenu: 'artifork-desktop:windows-menu',
} as const

/** Desktop release update state rendered by desktop-owned UI. */
export type DesktopUpdatePreparationFailureKind = 'stop-failed' | 'tasks-changed' | 'tasks-unavailable' | 'fullscreen-timeout'

export interface DesktopUpdateState {
  readonly phase: 'idle' | 'checking' | 'available' | 'downloading' | 'verifying' | 'installing' | 'ready' | 'error'
  readonly version?: string
  readonly message?: string
  /** Main-owned diagnostics without subprocess output or credentials; hidden until expanded. */
  readonly technicalDetails?: string
  readonly percent?: number
  readonly failedOperation?: 'check' | 'download' | 'install'
  /** Main-owned preparation cause; UI wording is selected by the active locale. */
  readonly preparationFailure?: DesktopUpdatePreparationFailureKind
}

/** Classified failure copy selected by the Web locale without exposing raw updater diagnostics. */
export type DesktopUpdateFailureKind =
  | 'check'
  | 'check-network'
  | 'download'
  | 'download-network'
  | 'install'
  | 'install-network'
  | 'stop-failed'
  | 'tasks-changed'
  | 'tasks-unavailable'
  | 'fullscreen-timeout'

/** Semantic status content; actions open main-process confirmation dialogs only. */
export interface DesktopUpdatePresentation {
  readonly phase: DesktopUpdateState['phase']
  readonly version?: string
  readonly percent?: number
  readonly failure?: DesktopUpdateFailureKind
}

/** Product documents cannot supply update versions, package URLs, or installation authorization. */
export interface ArtiforkDesktopProductApi {
  readonly fileActions: DesktopFileActions
  readonly protocolVersion: 1
  readonly browser: DesktopBrowserBridge
  readonly fileDrag: DesktopFileDrag
  readonly keyboard: DesktopKeyboardApi
  readonly shortcuts: DesktopShortcutsApi
  /**
   * Local machine description for the feedback questionnaire.
   * @returns `name=value` fields separated by `; `, with no hostname, user name, or serial number.
   */
  deviceInfo(): Promise<string>
  readonly updates: {
    status(): Promise<DesktopUpdatePresentation>
    open(): Promise<void>
    subscribe(listener: (state: DesktopUpdatePresentation) => void): () => void
  }
}

/** Scheme of Desktop-owned application documents. */
export const SCHEME = 'artifork-app'

/**
 * Reject IPC outside the allowed Desktop document origins.
 * @param event - IPC caller whose frame URL supplies the origin.
 * @param hostnames - Desktop document hosts allowed for this operation.
 */
export function assertDesktopSender(event: IpcMainInvokeEvent, hostnames: readonly string[]): void {
  const senderFrame = event.senderFrame
  if (senderFrame === null) throw new Error('artifork desktop: rejected IPC without a sender frame')
  const url = new URL(senderFrame.url)
  if (url.protocol !== `${SCHEME}:` || !hostnames.includes(url.hostname)) {
    throw new Error('artifork desktop: rejected IPC from an unowned renderer')
  }
}
