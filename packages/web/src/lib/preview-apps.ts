export interface PreviewStartPayload {
  appId?: string;
  installFirst: false;
}

export function previewStartPayload(appId?: string | null): PreviewStartPayload {
  return appId !== undefined && appId !== null && appId.length > 0
    ? { appId, installFirst: false }
    : { installFirst: false };
}
