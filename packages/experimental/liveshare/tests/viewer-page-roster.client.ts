/**
 * Test-only client roster of the assembled viewer page.
 *
 * A served viewer page is the owner's own Web shell with the owner's client plugins; this roster is the
 * subset the viewer page specs need: the wire plugin, the Gateway, remote access, the Session/Workspace controllers,
 * the menu service, presentation plugins, and the Liveshare `./client` face, which mounts the viewer surfaces when the
 * carrier names a share. Every row is the package's own `/client` face registered as a module-table
 * factory. It must be imported only after {@link prepareViewerRemoteFaces} answered the generated
 * `/remote` faces these plugins import.
 *
 * @module @artifork/experimental-liveshare/tests/viewer-page-roster
 */

import * as apiGateway from '@artifork/api-gateway/client'
import * as apiRemoteAccess from '@artifork/api-remote-access/client'
import * as apiRemotes from '@artifork/api-remotes/client'
import * as apiSessionController from '@artifork/api-session-controller/client'
import * as apiWorkspaceController from '@artifork/api-workspace-controller/client'
import * as clientConnection from '@artifork/client-connection/client'
import * as clientFileUpload from '@artifork/client-file-upload/client'
import * as clientLocale from '@artifork/client-locale/client'
import * as clientModules from '@artifork/client-modules/client'
import * as clientResources from '@artifork/client-resources/client'
import * as clientShortcuts from '@artifork/client-shortcuts/client'
import * as uiAttachment from '@artifork/client-ui-attachment/client'
import * as uiChat from '@artifork/client-ui-chat/client'
import * as uiContextMenu from '@artifork/client-ui-context-menu/client'
import * as uiConversation from '@artifork/client-ui-conversation/client'
import * as uiDeliverables from '@artifork/client-ui-deliverables/client'
import * as uiFileDrag from '@artifork/client-ui-file-drag/client'
import * as uiLayout from '@artifork/client-ui-layout/client'
import * as uiRenderer from '@artifork/client-ui-renderer/client'
import * as uiSession from '@artifork/client-ui-session/client'
import * as uiSettings from '@artifork/client-ui-settings/client'
import * as uiSidebar from '@artifork/client-ui-sidebar/client'
import * as uiSidebarRight from '@artifork/client-ui-sidebar-right/client'
import * as uiTheme from '@artifork/client-ui-theme/client'
import * as uiTool from '@artifork/client-ui-tool/client'
import * as uiTrajectory from '@artifork/client-ui-trajectory/client'
import * as uiWorkspace from '@artifork/client-ui-workspace/client'
import * as typertRegistry from '@artifork/typert-registry/client'
import * as liveshare from '../src/client/index.ts'

/** One module-table row: the entry id the Loader creates, and that plugin's client exports. */
export interface ViewerPageRosterRow {
  readonly id: string
  readonly exports: Readonly<Record<string, unknown>>
}

/** Entry id of the module-system bootstrap whose exports the facade hands to the module system. */
export const VIEWER_PAGE_BOOTSTRAP_ID = '@artifork/client-modules'

/** The viewer page roster; Cordis composes these entries by service injection, so order is irrelevant. */
export const VIEWER_PAGE_ROSTER: readonly ViewerPageRosterRow[] = [
  { id: '@artifork/typert-registry', exports: typertRegistry },
  { id: '@artifork/experimental-liveshare', exports: liveshare },
  { id: VIEWER_PAGE_BOOTSTRAP_ID, exports: clientModules },
  { id: '@artifork/client-connection', exports: clientConnection },
  { id: '@artifork/api-gateway', exports: apiGateway },
  { id: '@artifork/api-remote-access', exports: apiRemoteAccess },
  { id: '@artifork/api-remotes', exports: apiRemotes },
  { id: '@artifork/api-session-controller', exports: apiSessionController },
  { id: '@artifork/api-workspace-controller', exports: apiWorkspaceController },
  { id: '@artifork/client-file-upload', exports: clientFileUpload },
  { id: '@artifork/client-locale', exports: clientLocale },
  { id: '@artifork/client-resources', exports: clientResources },
  { id: '@artifork/client-shortcuts', exports: clientShortcuts },
  { id: '@artifork/client-ui-renderer', exports: uiRenderer },
  { id: '@artifork/client-ui-theme', exports: uiTheme },
  { id: '@artifork/client-ui-settings', exports: uiSettings },
  { id: '@artifork/client-ui-layout', exports: uiLayout },
  { id: '@artifork/client-ui-session', exports: uiSession },
  { id: '@artifork/client-ui-sidebar', exports: uiSidebar },
  { id: '@artifork/client-ui-conversation', exports: uiConversation },
  { id: '@artifork/client-ui-chat', exports: uiChat },
  { id: '@artifork/client-ui-context-menu', exports: uiContextMenu },
  { id: '@artifork/client-ui-tool', exports: uiTool },
  { id: '@artifork/client-ui-attachment', exports: uiAttachment },
  { id: '@artifork/client-ui-file-drag', exports: uiFileDrag },
  { id: '@artifork/client-ui-sidebar-right', exports: uiSidebarRight },
  { id: '@artifork/client-ui-trajectory', exports: uiTrajectory },
  { id: '@artifork/client-ui-deliverables', exports: uiDeliverables },
  { id: '@artifork/client-ui-workspace', exports: uiWorkspace },
]
