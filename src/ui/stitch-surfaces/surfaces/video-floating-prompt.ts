import type { ResourceSchema } from '@ui/stitch-runtime';
import { element } from '../builders/primitives';

const schema: ResourceSchema = {
  openMode: 'modal',
  createView(ctx) {
    const prompt = ctx.appData.videoFloatingPrompt;
    const label = ctx.t?.('videoPromptAction', prompt.label) ?? prompt.label;
    const dismissLabel = ctx.t?.('videoPromptDismiss', prompt.dismissLabel) ?? prompt.dismissLabel;

    return {
      id: 'video-floating-prompt',
      kind: 'standalone-page',
      className: 'video-floating-prompt',
      dataset: {
        role: 'video-floating-prompt'
      },
      children: [
        element(
          'button',
          {
            className: 'video-floating-prompt__bubble',
            type: 'button',
            ariaLabel: label,
            dataset: {
              role: 'video-floating-prompt-bubble',
              ignoreClick: 'false'
            },
            onClick: { id: 'video-floating-prompt:primary' }
          },
          [
            element('span', {
              className: 'video-floating-prompt__icon',
              dataset: { role: 'video-floating-prompt-icon' }
            }),
            element(
              'span',
              {
                className: 'video-floating-prompt__hint',
                dataset: { role: 'video-floating-prompt-hint', baseTitle: label }
              },
              [
                element('span', { className: 'video-floating-prompt__label', text: label }),
                element('span', {
                  className: 'video-floating-prompt__shortcut',
                  text: promptShortcutText(prompt.shortcut)
                })
              ]
            )
          ]
        ),
        element('button', {
          className: 'video-floating-prompt__close',
          type: 'button',
          text: '×',
          ariaLabel: dismissLabel,
          onClick: { id: 'video-floating-prompt:dismiss' }
        })
      ]
    };
  }
};

export function promptShortcutText(shortcut: string): string {
  return shortcut.replace(/^alt\+/i, 'Alt ');
}

export default schema;
