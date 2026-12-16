import { getContentI18nResource, getContentMessages } from '../../i18n/context';
export async function resolveFragmentCommentHeading(): Promise<string> {
  try {
    const messages = getContentI18nResource()?.messages ?? (await getContentMessages());
    const heading = messages.exportFragmentCommentHeading?.trim();
    if (!heading) {
      throw new Error('Missing fragment comment heading');
    }
    return heading;
  } catch (error) {
    console.warn('[selection-controller] Failed to resolve fragment comment heading:', error);
    throw new Error('Missing fragment comment heading');
  }
}
