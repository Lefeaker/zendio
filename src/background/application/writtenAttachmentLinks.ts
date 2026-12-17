import type {
  PreparedClipAttachments,
  PreparedClipAttachment
} from './videoScreenshotAttachmentPlanner';
import { matchesAllocatedPath } from '../../shared/paths/allocatedName';
import { renderAttachmentMarkdownUrl } from '../../shared/attachments/videoScreenshotAttachmentTemplates';
import {
  encodeAttachmentMarkdownPath,
  replaceClipAttachmentReferences
} from '../../shared/attachments/clipAttachmentReferences';

/** A local collision only changes the final path segment, never the note's base. */
function allocatedAttachmentLink(attachment: PreparedClipAttachment, actual: string) {
  const name = actual.slice(actual.lastIndexOf('/') + 1);
  const relative =
    attachment.markdownPath.slice(0, attachment.markdownPath.lastIndexOf('/') + 1) + name;
  return {
    id: attachment.id,
    markdownUrl: renderAttachmentMarkdownUrl(attachment, {
      generatedFileName: encodeAttachmentMarkdownPath(name),
      generatedAttachmentFilePath: encodeAttachmentMarkdownPath(actual),
      markdownPath: relative
    })
  };
}

export function resolveWrittenAttachmentLinks(
  source: string,
  prepared: PreparedClipAttachments,
  confirmed?: readonly { outputPath: string }[]
) {
  return confirmed?.some((item, i) => item.outputPath !== prepared.attachments[i]?.outputPath)
    ? replaceClipAttachmentReferences(
        source,
        prepared.attachments.map((item, i) => {
          const path = confirmed[i]?.outputPath;
          return path && path !== item.outputPath ? allocatedAttachmentLink(item, path) : item;
        })
      )
    : prepared.markdown;
}

export function confirmedPathMatches(
  attachment: PreparedClipAttachment | undefined,
  path: string,
  target: string
) {
  return (
    !!attachment &&
    (attachment.outputPath === path ||
      (target === 'local-folder' && matchesAllocatedPath(attachment.outputPath, path)))
  );
}
