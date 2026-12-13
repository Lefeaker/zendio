import type { ResourceSchema } from '@ui/stitch-runtime';
import { createUiIconByName } from '../../foundation/icons';
import { element } from '../builders/primitives';

function preferenceRow(preference: 'autoPauseEnabled' | 'captureScreenshotEnabled', label: string) {
  return element(
    'label',
    {
      className: 'aiob-video-control-bar-popover__option'
    },
    [
      element('input', {
        type: 'checkbox',
        dataset: {
          preference
        }
      }),
      element('span', {
        text: label
      })
    ]
  );
}

const schema: ResourceSchema = {
  openMode: 'modal',
  createView(ctx) {
    const surface = ctx.appData.videoControlBarPopover ?? {
      texts: {
        notePlaceholder: '',
        noteAriaLabel: '',
        autoPauseLabel: '',
        screenshotLabel: ''
      },
      preferences: {
        autoPauseEnabled: true,
        captureScreenshotEnabled: true
      }
    };

    return {
      id: 'video-control-bar-popover',
      kind: 'standalone-page',
      className: 'video-control-bar-popover-surface',
      children: [
        element('input', {
          type: 'text',
          className: 'aiob-video-control-bar-popover__note-input',
          dataset: {
            aiobVideoControlBarNoteInput: 'true'
          }
        }),
        element(
          'button',
          {
            type: 'button',
            className: 'aiob-video-control-bar-popover__submit',
            ariaLabel:
              ctx.t?.('videoPanelAdd', surface.texts.noteAriaLabel) ?? surface.texts.noteAriaLabel,
            onClick: { id: 'video-control-bar-popover:submit' }
          },
          () => [createUiIconByName('CornerDownLeft', { size: 16, strokeWidth: 1.8 })]
        ),
        preferenceRow('autoPauseEnabled', surface.texts.autoPauseLabel),
        preferenceRow('captureScreenshotEnabled', surface.texts.screenshotLabel)
      ]
    };
  }
};

export default schema;
