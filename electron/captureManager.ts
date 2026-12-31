import {
  desktopCapturer,
  screen,
  shell,
  systemPreferences,
  type Display,
} from 'electron';
import type { ScreenshotResult, ShieldTestResult } from './contracts';
import type { WindowManager } from './windowManager';

const isMac = process.platform === 'darwin';
const isWin = process.platform === 'win32';
const MAX_CAPTURE_WIDTH = 2200;
const CAPTURE_TIMEOUT_MS = 10_000;

export interface PermissionStatusReport {
  microphone: 'granted' | 'denied' | 'restricted' | 'not-determined' | 'unknown';
  screen: 'granted' | 'denied' | 'restricted' | 'not-determined' | 'unknown';
  platform: string;
}

function normalizeMediaStatus(
  status: string | undefined
): PermissionStatusReport['microphone'] {
  if (
    status === 'granted' ||
    status === 'denied' ||
    status === 'restricted' ||
    status === 'not-determined'
  ) {
    return status;
  }
  return 'unknown';
}

function resolveDisplay(displayId?: string): Display | null {
  const all = screen.getAllDisplays();
  if (all.length === 0) {
    return null;
  }
  if (displayId) {
    const exact = all.find((d) => String(d.id) === displayId);
    if (exact) return exact;
  }
  try {
    const cursor = screen.getCursorScreenPoint();
    return screen.getDisplayNearestPoint(cursor);
  } catch {
    try {
      return screen.getPrimaryDisplay();
    } catch {
      return all[0] ?? null;
    }
  }
}

function computeThumbnailSize(display: Display): { width: number; height: number } {
  const scale = display.scaleFactor || 1;
  const physicalW = Math.max(1, Math.round(display.size.width * scale));
  const physicalH = Math.max(1, Math.round(display.size.height * scale));
  const ratio = physicalH / physicalW;
  const width = Math.min(physicalW, MAX_CAPTURE_WIDTH);
  const height = Math.max(1, Math.round(width * ratio));
  return { width, height };
}

export class CaptureManager {
  private captureInFlight = false;
  private captureGeneration = 0;

  public resetInFlight(): void {
    this.captureInFlight = false;
    this.captureGeneration += 1;
  }

  public async captureDisplay(displayId?: string): Promise<ScreenshotResult> {
    if (this.captureInFlight) {
      throw new Error('A screen capture is already in progress. Please wait a moment and try again.');
    }

    this.captureInFlight = true;
    const generation = ++this.captureGeneration;
    try {
      const targetDisplay = resolveDisplay(displayId);
      if (!targetDisplay) {
        throw new Error('No display available for screenshot capture.');
      }
      const targetId = String(targetDisplay.id);
      const thumbnailSize = computeThumbnailSize(targetDisplay);

      let sources: Electron.DesktopCapturerSource[] = [];
      let timeoutId: ReturnType<typeof setTimeout> | null = null;
      try {
        sources = await Promise.race([
          desktopCapturer.getSources({
            types: ['screen'],
            thumbnailSize,
          }),
          new Promise<never>((_, reject) => {
            timeoutId = setTimeout(() => {
              reject(new Error(`Screen capture timed out after ${CAPTURE_TIMEOUT_MS / 1000} seconds.`));
            }, CAPTURE_TIMEOUT_MS);
          }),
        ]);
      } catch (err) {
        const detail = err instanceof Error ? err.message : String(err);
        if (isMac) {
          throw new Error(
            `Screen Recording permission required (${detail}). Open System Settings → Privacy & Security → Screen & System Audio Recording, enable Lark Copilot, and restart the app.`
          );
        }
        throw new Error(`Screenshot capture failed: ${detail}`);
      } finally {
        if (timeoutId) {
          clearTimeout(timeoutId);
          timeoutId = null;
        }
      }

      if (this.captureGeneration !== generation) {
        throw new Error('Screen capture was cancelled or superseded.');
      }

      if (sources.length === 0) {
        throw new Error(
          isMac
            ? 'No display sources returned. Grant Screen Recording permission in System Settings → Privacy & Security → Screen & System Audio Recording, then restart Lark Copilot.'
            : 'No display source available for screenshot capture.'
        );
      }

      const allDisplays = screen.getAllDisplays();
      const primaryDisplayId = allDisplays.length > 0 ? String(screen.getPrimaryDisplay().id) : '';
      const matched =
        sources.find((s) => s.display_id && String(s.display_id) === targetId) ||
        (primaryDisplayId
          ? sources.find((s) => s.display_id && String(s.display_id) === primaryDisplayId)
          : undefined) ||
        sources[0];

      const image = matched.thumbnail;
      if (image.isEmpty()) {
        throw new Error(
          isMac
            ? 'Captured image was empty. Verify Screen Recording permission is granted for Lark Copilot in System Settings → Privacy & Security → Screen & System Audio Recording and restart the app.'
            : 'Captured display image was empty.'
        );
      }

      const size = image.getSize();
      const pngBuffer = image.toPNG();
      const base64 = pngBuffer.toString('base64');

      return {
        dataUrl: `data:image/png;base64,${base64}`,
        base64,
        mimeType: 'image/png',
        width: size.width,
        height: size.height,
        displayId: matched.display_id ? String(matched.display_id) : targetId,
        sourceName: matched.name || targetDisplay.label || 'Primary Display',
      };
    } finally {
      if (this.captureGeneration === generation) {
        this.captureInFlight = false;
      }
    }
  }

  public async testCaptureShield(
    windowManager: WindowManager,
    preferredDisplayId?: string
  ): Promise<ShieldTestResult> {
    const protectionRequested = windowManager.getNativeContentProtection();
    const overlayWasVisible = windowManager.isOverlayVisible();
    const effectiveDisplayId =
      (preferredDisplayId && preferredDisplayId.trim()) ||
      windowManager.getActiveDisplayId();
    const targetDisplay = resolveDisplay(effectiveDisplayId);
    const testedAt = Date.now();

    if (!targetDisplay) {
      return {
        protectionRequested,
        overlayWasVisible,
        overlayDetectedInCapture: 'inconclusive',
        displayName: 'Unknown Display',
        note: 'No active display was detected for the screen-capture shield test.',
        testedAt,
      };
    }

    const displayName = targetDisplay.label || `Display ${targetDisplay.id}`;

    if (!overlayWasVisible) {
      return {
        protectionRequested,
        overlayWasVisible: false,
        overlayDetectedInCapture: 'inconclusive',
        displayName,
        note: 'The floating overlay was hidden during this test, so screen-capture exclusion could not be evaluated. Open the overlay and run this test again.',
        testedAt,
      };
    }

    // Perform an actual capture request to verify permission and OS capture pipeline health
    try {
      await this.captureDisplay(String(targetDisplay.id));
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      return {
        protectionRequested,
        overlayWasVisible: true,
        overlayDetectedInCapture: 'inconclusive',
        displayName,
        note: `Capture test could not complete on ${displayName}: ${detail}`,
        testedAt,
      };
    }

    if (!protectionRequested) {
      return {
        protectionRequested: false,
        overlayWasVisible: true,
        overlayDetectedInCapture: 'possibly-visible',
        displayName,
        note: 'Native screen-capture protection is currently OFF. Your overlay is likely visible in screenshots and shared screens. Enable Privacy Protection or Screen Capture Exclusion to request OS-level hiding.',
        testedAt,
      };
    }

    return {
      protectionRequested: true,
      overlayWasVisible: true,
      overlayDetectedInCapture: 'inconclusive',
      displayName,
      note: isMac
        ? `OS capture exclusion (NSWindowSharingNone) is active on ${displayName}, and the local capture succeeded. Because automated checks cannot guarantee third-party capture behavior (especially Zoom's "Advanced capture with window filtering", OBS ScreenCaptureKit, or certain browser pickers), verify with a test call before sharing your screen.`
        : `OS capture exclusion (SetWindowDisplayAffinity) is active on ${displayName}, and the local capture succeeded. Because third-party tools (such as Zoom's "Advanced capture with window filtering" or older GPU drivers) can behave differently, verify with a test call before sharing your screen.`,
      testedAt,
    };
  }

  public getPermissions(): PermissionStatusReport {
    if (isMac) {
      try {
        const mic = systemPreferences.getMediaAccessStatus('microphone');
        const scr = systemPreferences.getMediaAccessStatus('screen');
        return {
          microphone: normalizeMediaStatus(mic),
          screen: normalizeMediaStatus(scr),
          platform: process.platform,
        };
      } catch {
        return {
          microphone: 'unknown',
          screen: 'unknown',
          platform: process.platform,
        };
      }
    }

    return {
      microphone: 'unknown',
      screen: 'unknown',
      platform: process.platform,
    };
  }

  public async openPermissionSettings(kind: 'microphone' | 'screen'): Promise<void> {
    if (isMac) {
      const pane =
        kind === 'microphone'
          ? 'x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone'
          : 'x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture';
      await shell.openExternal(pane);
      return;
    }

    if (isWin) {
      const uri =
        kind === 'microphone'
          ? 'ms-settings:privacy-microphone'
          : 'ms-settings:privacy-graphicsCaptureProgrammatic';
      await shell.openExternal(uri);
    }
  }
}
