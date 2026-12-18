import type {
  ButtonVariant,
  NodeChild,
  NodeSchema,
  ExportDestinationSurfacePreview,
  RuntimeSessionLabels,
  RuntimeSurfaceContext,
  SurfaceAction
} from '@ui/stitch-runtime';
import { RUNTIME_SURFACE_FALLBACK_MESSAGES } from '@i18n/catalog/runtimeSurfaceFallbackMessages';
import { surfaceMessage } from './surfaceMessage';
import { iconButton } from './iconButton';
import type { UiIconName } from '../../foundation/icons';
import { buttonNode, div, element, span, strong } from './primitives';
import { runtimeClassNames as classNames } from './classNames';

export function surfaceStage(children: NodeSchema[]): NodeSchema {
  return element('div', { className: classNames.surface.stage }, children);
}

export function surfaceWindow(className: string, children: NodeSchema[]): NodeSchema {
  return element(
    'div',
    { className: [classNames.surface.window, className].filter(Boolean).join(' ') },
    children
  );
}

export function sessionPanelShell(
  windowClassName: string,
  children: NodeSchema[],
  ariaLabels: {
    resizeHeight: string;
    resizePanel: string;
  } = {
    resizeHeight: RUNTIME_SURFACE_FALLBACK_MESSAGES.schemaRuntimeSurfaceResizePanelHeightAriaLabel,
    resizePanel: RUNTIME_SURFACE_FALLBACK_MESSAGES.schemaRuntimeSurfaceResizePanelAriaLabel
  }
): NodeSchema {
  return div(classNames.session.panelRail, [
    element('div', {
      className: classNames.session.heightResizeHandle,
      role: 'separator',
      ariaLabel: ariaLabels.resizeHeight,
      dataset: { role: 'session-panel-height-resize-handle' }
    }),
    element('div', {
      className: classNames.session.resizeHandle,
      role: 'separator',
      ariaLabel: ariaLabels.resizePanel,
      dataset: { role: 'session-panel-resize-handle' }
    }),
    surfaceWindow(windowClassName, children)
  ]);
}

export function surfaceBrand(iconUrl: string, title: string, subtitle: string | null): NodeSchema {
  const normalizedIconUrl = iconUrl.trim();
  if (!normalizedIconUrl) {
    throw new Error('Runtime surface iconUrl must be non-empty');
  }
  return div(classNames.surface.windowBrand, [
    element(
      'a',
      {
        className: classNames.surface.windowIcon,
        href: '/options/index.html',
        target: '_blank',
        rel: 'noopener noreferrer',
        ariaLabel: (current) =>
          current.t?.('settingsTitle', RUNTIME_SURFACE_FALLBACK_MESSAGES.settingsTitle) ??
          RUNTIME_SURFACE_FALLBACK_MESSAGES.settingsTitle,
        dataset: { actionId: 'surface:openOptions' },
        onClick: { id: 'surface:openOptions' }
      },
      [
        element('img', {
          className: 'surface-window-icon-image',
          src: normalizedIconUrl,
          alt: ''
        })
      ]
    ),
    div(classNames.surface.headingCopy, [
      strong(title, classNames.surface.windowTitle),
      subtitle ? span(classNames.surface.windowSubtitle, subtitle) : null
    ])
  ]);
}

export function sessionHeader(
  labels: RuntimeSessionLabels,
  iconUrl: string,
  collapseAriaLabel = RUNTIME_SURFACE_FALLBACK_MESSAGES.schemaRuntimeSurfaceCollapsePanelAriaLabel
): NodeSchema {
  return div(classNames.surface.windowHeader, [
    surfaceBrand(iconUrl, labels.title, labels.subtitle),
    element('button', {
      className: classNames.session.collapseTrigger,
      type: 'button',
      text: '⌄',
      ariaLabel: collapseAriaLabel,
      dataset: { actionId: 'session:toggleCollapse' },
      onClick: { id: 'session:toggleCollapse' }
    })
  ]);
}

export function sessionFirstUseGuide(t: RuntimeSurfaceContext['t']): NodeSchema {
  return element('aside', { className: 'session-first-use-guide', role: 'note' }, [
    div('session-first-use-guide-header', [
      strong(surfaceMessage(t, 'sessionPanelGuideTitle'), 'session-first-use-guide-title'),
      buttonNode(surfaceMessage(t, 'infoDialogConfirm'), 'ghost', 'session:dismissFirstUseGuide')
    ]),
    element('p', {
      className: 'session-first-use-guide-resize',
      text: surfaceMessage(t, 'sessionPanelGuideResize')
    }),
    element('p', {
      className: 'session-first-use-guide-settings',
      text: surfaceMessage(t, 'sessionPanelGuideSettings')
    })
  ]);
}

export function actionRow(
  actions: Array<{ id?: string; label: string; variant?: ButtonVariant; icon?: UiIconName }>
): NodeSchema {
  return div(
    classNames.surface.actionRow,
    actions.map(({ id, label, variant, icon }) => {
      if (!icon || !id) return buttonNode(label, variant ?? 'ghost', id);
      return iconButton({ id, label, icon, className: 'surface-icon-action', size: 20 });
    })
  );
}

export function surfaceBody(className: string, children: NodeChild[]): NodeSchema {
  return div([classNames.surface.windowBody, className].filter(Boolean).join(' '), children);
}

export function surfaceFooter(children: NodeChild[], className?: string): NodeSchema {
  return div([classNames.surface.windowFooter, className].filter(Boolean).join(' '), children);
}

export function exportDestinationRow(
  destination?: ExportDestinationSurfacePreview,
  t?: RuntimeSurfaceContext['t'],
  setupInMenu = false
): NodeSchema | null {
  if (!destination) {
    return null;
  }

  const setup =
    !destination.hasConfiguredVault && destination.setupUrl
      ? element('a', {
          className: 'export-destination-setup-link',
          text: surfaceMessage(t, 'schemaRuntimeSurfaceConfigureVaultLabel'),
          href: destination.setupUrl,
          target: '_blank',
          rel: 'noopener noreferrer'
        })
      : null;
  const row = div('export-destination-row', [
    element('details', { className: 'export-destination-menu' }, [
      element('summary', { className: 'export-destination-summary' }, [
        div('export-destination-copy', [
          element('span', {
            className: 'export-destination-eyebrow',
            text: surfaceMessage(t, 'schemaRuntimeSurfaceSaveToLabel')
          }),
          element('strong', { className: 'export-destination-label', text: destination.label }),
          element('span', {
            className: 'export-destination-path',
            text: destination.path,
            title: destination.path
          })
        ])
      ]),
      element(
        'div',
        {
          className: 'export-destination-options',
          onClick: { id: 'export-destination:select' }
        },
        [
          ...destination.options.map((option) =>
            element(
              'button',
              {
                className: ['export-destination-option', option.selected ? 'is-selected' : '']
                  .filter(Boolean)
                  .join(' '),
                type: 'button',
                dataset: {
                  actionId: 'export-destination:select',
                  destinationId: option.id
                }
              },
              [
                element('span', {
                  className: 'export-destination-option-label',
                  text: option.label
                }),
                element('span', {
                  className: 'export-destination-option-path',
                  text: option.path,
                  title: option.path
                })
              ]
            )
          ),
          setupInMenu ? setup : null
        ]
      )
    ]),
    setupInMenu ? null : setup
  ]);
  row.onClick = { id: 'surface:openOptions' };
  return row;
}

export function sessionItemList(items: NodeSchema[]): NodeSchema {
  return div(classNames.session.list, items);
}

export function sessionFooterBar(
  counter: string,
  actions: Array<SurfaceAction & { role?: string }>,
  destination: ExportDestinationSurfacePreview | undefined,
  t: RuntimeSurfaceContext['t'],
  entryCount?: string
): NodeSchema {
  return div(classNames.session.footerBar, [
    exportDestinationRow(destination, t, true),
    surfaceFooter([
      element('div', {
        className: classNames.session.footerCounter,
        text: counter,
        ...(entryCount && { title: entryCount })
      }),
      div(
        classNames.session.footerActions,
        actions.map(({ label, variant, id, role }) =>
          buttonNode(label, variant ?? 'ghost', id, undefined, role ? { role } : undefined)
        )
      )
    ])
  ]);
}
