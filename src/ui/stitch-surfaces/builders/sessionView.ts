import type {
  NodeSchema,
  RuntimeSessionLabels,
  RuntimeSessionSurfaceId,
  RuntimeSurfaceContext,
  ViewSchema
} from '@ui/stitch-runtime';
import { runtimeClassNames as classNames } from './classNames';
import { div } from './primitives';
import {
  sessionFirstUseGuide,
  sessionFooterBar,
  sessionHeader,
  sessionItemList,
  sessionPanelShell,
  surfaceBody
} from './surfaceChrome';
import { RUNTIME_SURFACE_FALLBACK_MESSAGES } from '@i18n/catalog/runtimeSurfaceFallbackMessages';
import { surfaceMessage } from './surfaceMessage';

export function sessionView(
  ctx: RuntimeSurfaceContext,
  mode: RuntimeSessionSurfaceId,
  labels: RuntimeSessionLabels,
  items: NodeSchema[]
): ViewSchema {
  const { t } = ctx;
  const surface = ctx.appData[mode];
  const reader = mode === 'reader';
  const count = surface.counter;
  const entryCount =
    typeof count === 'string'
      ? count
      : (t?.(count === 0 ? `${mode}PanelCounterZero` : `${mode}PanelCounter`, String(count), {
          count
        }) ?? String(count));
  const counter = reader ? entryCount : videoScreenshotCount(ctx);
  const actions = surface.actions.map((action) => {
    const key =
      action.id === `${mode}:finish`
        ? (`${mode}PanelFinish` as const)
        : action.id === `${mode}:cancel`
          ? (`${mode}PanelCancel` as const)
          : undefined;
    const role =
      action.id === 'video:finish'
        ? 'finish-btn'
        : action.id === 'video:cancel'
          ? 'close-btn'
          : undefined;
    return {
      ...action,
      label: key ? (t?.(key, action.label) ?? action.label) : action.label,
      ...(role ? { role } : {})
    };
  });
  const collapsePanelLabel = surfaceMessage(t, 'schemaRuntimeSurfaceCollapsePanelAriaLabel');
  const expandPanelLabel = surfaceMessage(t, 'schemaRuntimeSurfaceExpandPanelAriaLabel');
  return {
    id: mode,
    kind: 'modal',
    title: surfaceMessage(t, reader ? 'schemaRuntimeReaderTitle' : 'schemaRuntimeVideoTitle'),
    description: surfaceMessage(
      t,
      reader ? 'schemaRuntimeReaderDescription' : 'schemaRuntimeVideoDescription'
    ),
    surfacePlacement: 'floating-bottom-right',
    surfaceSkin: 'session',
    dataset: { expandPanelLabel, collapsePanelLabel },
    children: [
      div('resource-modal-stack', [
        sessionPanelShell(
          `${mode}-surface-window`,
          [
            sessionHeader(labels, surface.iconUrl, collapsePanelLabel),
            sessionFirstUseGuide(t),
            surfaceBody(reader ? classNames.session.bodyReader : classNames.session.bodyVideo, [
              sessionItemList(items)
            ]),
            sessionFooterBar(
              counter,
              actions,
              surface.destination,
              t,
              reader ? undefined : entryCount
            )
          ],
          {
            resizeHeight: surfaceMessage(t, 'schemaRuntimeSurfaceResizePanelHeightAriaLabel'),
            resizePanel: surfaceMessage(t, 'schemaRuntimeSurfaceResizePanelAriaLabel')
          }
        )
      ])
    ]
  };
}

function videoScreenshotCount({ t, appData }: RuntimeSurfaceContext): string {
  const count = appData.video.captures.filter((capture) =>
    capture.screenshotState ? capture.screenshotState === 'on' : capture.hasScreenshot
  ).length;
  const fallback = RUNTIME_SURFACE_FALLBACK_MESSAGES.videoPanelScreenshotCount.replace(
    '{count}',
    String(count)
  );
  return t?.('videoPanelScreenshotCount', fallback, { count }) ?? fallback;
}
