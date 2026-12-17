import type {
  NodeSchema,
  ResourceSchema,
  RuntimeSurfaceContent,
  RuntimeSurfaceContext,
  SupportChannel
} from '@ui/stitch-runtime';
import { actionRow, surfaceBody, surfaceStage, surfaceWindow } from '../builders/surfaces';
import { surfaceMessage } from '../builders/surfaceMessage';
import { div, element, strong } from '../builders/primitives';

type TaskSuccessSurface = RuntimeSurfaceContent['taskSuccess'];

const schema: ResourceSchema = {
  openMode: 'modal',
  createView(ctx) {
    const surface = ctx.appData.taskSuccess;
    const supportLinks = localizeSupportLinks(surface.supportChannels, ctx);
    const supportTitle = surfaceMessage(ctx.t, 'supportPromptTitle');
    const statusMessage = resolveStatusMessage(surface, ctx);
    const likeLabel = ctx.t?.('supportPromptLikeLabel', surface.likeLabel) ?? surface.likeLabel;
    const dislikeLabel =
      ctx.t?.('supportPromptDislikeLabel', surface.dislikeLabel) ?? surface.dislikeLabel;
    const dismissLabel =
      ctx.t?.('supportPromptDismiss', surface.dismissLabel) ?? surface.dismissLabel;
    const statusDetail = surface.statusDetail
      ? surface.status === 'success'
        ? (ctx.t?.('schemaRuntimeTaskSuccessStatusDetail', surface.statusDetail) ??
          surface.statusDetail)
        : surface.statusDetail
      : null;
    const savedPath = surface.status === 'success' ? surface.savedPath : undefined;
    const progressAriaLabel = surfaceMessage(ctx.t, 'schemaRuntimeTaskSuccessProgressAriaLabel');

    return {
      id: 'task-success',
      kind: 'modal',
      title: surfaceMessage(ctx.t, 'schemaRuntimeTaskSuccessTitle'),
      description: surfaceMessage(ctx.t, 'schemaRuntimeTaskSuccessDescription'),
      surfacePlacement: 'floating-bottom-right',
      surfaceSkin: 'task-success',
      children: [
        div('resource-modal-stack', [
          surfaceStage([
            surfaceWindow('task-success-window', [
              div('surface-window-header task-success-header', [
                div('task-status-copy', [
                  element('span', { className: 'task-header-status', text: statusMessage }),
                  savedPath
                    ? savedFile(savedPath)
                    : statusDetail
                      ? element('span', { className: 'task-status-detail', text: statusDetail })
                      : null
                ]),
                element('button', {
                  className: 'task-receipt-close',
                  type: 'button',
                  text: '×',
                  ariaLabel: surfaceMessage(ctx.t, 'contactModalCloseButton'),
                  dataset: { actionId: 'resource:close' },
                  onClick: { id: 'resource:close' }
                })
              ]),
              taskProgress(surface.progress, progressAriaLabel),
              surfaceBody('task-success-body', [
                div('task-feedback-card', [
                  div('task-feedback-row', [
                    actionRow([
                      { id: 'task-success:like', label: likeLabel, icon: 'ThumbsUp' },
                      { id: 'task-success:dislike', label: dislikeLabel, icon: 'ThumbsDown' }
                    ]),
                    supportStrip(supportLinks, supportTitle),
                    element('span', {
                      className: 'task-feedback-dismiss',
                      text: dismissLabel
                    })
                  ])
                ])
              ])
            ])
          ])
        ])
      ]
    };
  }
};

function savedFile(path: string): NodeSchema {
  const name = path.split('/').at(-1) || path;
  return element('details', { className: 'task-status-detail task-saved-file' }, [
    element('summary', { title: path }, [element('span', { text: name })]),
    element('div', { className: 'task-saved-path', text: path })
  ]);
}

function taskProgress(
  progress: { value: number; variant: string } | undefined,
  ariaLabel: string
): NodeSchema {
  const value = Math.max(0, Math.min(100, Number(progress?.value ?? 0)));
  const variant = progress?.variant ?? 'progress';
  return div('task-progress-shell', [
    element(
      'div',
      {
        className: `task-progress-track is-${variant}`,
        role: 'progressbar',
        ariaLabel,
        dataset: { role: 'task-progress' },
        style: { '--task-progress-value': `${value}%` }
      },
      [element('div', { className: 'task-progress-fill' })]
    )
  ]);
}

function supportStrip(items: SupportChannel[], label: string): NodeSchema {
  return element(
    'div',
    { className: 'task-support-strip', role: 'group', ariaLabel: label },
    items.map((item) => {
      const supportId = resolveSupportChannelId(item);
      const hasExpandableImage = Boolean(item.icon && item.image);
      const media = item.icon
        ? element('img', {
            className: 'task-support-logo',
            src: item.icon,
            alt: ''
          })
        : null;
      const className = ['task-support-link', hasExpandableImage ? 'is-expandable' : '']
        .filter(Boolean)
        .join(' ');

      return element(
        item.href ? 'a' : hasExpandableImage ? 'button' : 'div',
        item.href
          ? {
              className,
              href: item.href,
              ariaLabel: item.title,
              target: '_blank',
              rel: 'noopener noreferrer'
            }
          : {
              className,
              ...(hasExpandableImage
                ? {
                    type: 'button',
                    ariaHaspopup: 'dialog',
                    ariaLabel: item.imageAlt ?? item.title,
                    dataset: {
                      role: resolveSupportChannelRole(supportId),
                      supportChannel: supportId
                    },
                    onClick: {
                      id: 'task-success:support-image-toggle',
                      args: [supportId, item.image, item.imageAlt ?? item.title]
                    }
                  }
                : {})
            },
        [
          media,
          div('task-support-copy', [
            strong(item.title),
            item.subtitle ? element('span', { text: item.subtitle }) : null
          ])
        ]
      );
    })
  );
}

function resolveSupportChannelId(item: SupportChannel): string {
  if (item.id) {
    return item.id;
  }
  if (item.image?.includes('wechat-reward') || item.icon?.includes('wechat-reward')) {
    return 'wechat-reward';
  }
  return (
    item.title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '') || 'support'
  );
}

function resolveSupportChannelRole(supportId: string): string {
  return supportId === 'wechat-reward' ? 'wechat-reward-btn' : 'support-image-toggle';
}

function resolveStatusMessage(surface: TaskSuccessSurface, ctx: RuntimeSurfaceContext): string {
  const fallback = surface.statusMessage;
  const defaultVault = surface.defaultVaultName;

  // Progress and errors are already resolved by the feature, including descriptors and codes.
  if (surface.status !== 'success') {
    return fallback;
  }

  if (defaultVault) {
    return (
      ctx.t?.('supportPromptStatusSuccessWithVault', fallback, { vault: defaultVault }) ?? fallback
    );
  }

  return ctx.t?.('supportPromptStatusSuccess', fallback) ?? fallback;
}

function localizeSupportLinks(
  items: SupportChannel[],
  ctx: RuntimeSurfaceContext
): SupportChannel[] {
  return items.map((item) => {
    const keys = resolveSupportKeys(item);
    if (!keys) {
      return item;
    }

    const subtitle =
      item.subtitle !== undefined
        ? (ctx.t?.(keys.subtitle, item.subtitle) ?? item.subtitle)
        : undefined;

    return {
      ...item,
      title: ctx.t?.(keys.title, item.title) ?? item.title,
      ...(subtitle !== undefined ? { subtitle } : {})
    };
  });
}

function resolveSupportKeys(item: SupportChannel): {
  title: 'supportPromptKoFiTitle' | 'supportPromptAfdianTitle' | 'supportPromptGithubTitle';
  subtitle:
    | 'supportPromptKoFiDescription'
    | 'supportPromptAfdianDescription'
    | 'supportPromptGithubDescription';
} | null {
  const title = item.title.toLowerCase();
  const href = (item.href ?? '').toLowerCase();

  if (title.includes('ko-fi') || href.includes('ko-fi.com')) {
    return {
      title: 'supportPromptKoFiTitle',
      subtitle: 'supportPromptKoFiDescription'
    };
  }

  if (
    href.includes('afdian.com') ||
    title.includes('afdian') ||
    title.includes('wechat') ||
    item.icon?.includes('wechat-reward') ||
    item.image?.includes('wechat-reward')
  ) {
    return {
      title: 'supportPromptAfdianTitle',
      subtitle: 'supportPromptAfdianDescription'
    };
  }

  if (title.includes('github') || href.includes('github.com')) {
    return {
      title: 'supportPromptGithubTitle',
      subtitle: 'supportPromptGithubDescription'
    };
  }

  return null;
}

export default schema;
