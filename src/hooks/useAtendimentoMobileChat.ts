import { useEffect, useRef, useState } from 'react';

export const atendimentoMobileQuery = '(max-width: 1023px), (hover: none) and (pointer: coarse)';

export function isChatKeyboardVisible(viewportHeight: number, restingHeight: number, scale = 1): boolean {
  return Math.abs(scale - 1) < 0.05 && restingHeight - viewportHeight >= 110;
}

/** Only the enabled mobile thread relies on these measurements. App already tracks --real-vh. */
export function useAtendimentoMobileChat(enabled: boolean, threadOpen: boolean, composerFocused: boolean) {
  const [mobile, setMobile] = useState(false);
  const [keyboardOpen, setKeyboardOpen] = useState(false);
  const resting = useRef<{ height: number; width: number } | null>(null);
  useEffect(() => {
    if (!enabled || typeof window.matchMedia !== 'function') { setMobile(false); return; }
    const media = window.matchMedia(atendimentoMobileQuery);
    const update = () => setMobile(media.matches);
    update();
    media.addEventListener?.('change', update);
    return () => media.removeEventListener?.('change', update);
  }, [enabled]);

  useEffect(() => {
    if (!enabled || !mobile || !threadOpen) {
      resting.current = null;
      setKeyboardOpen(false);
      return;
    }
    const viewport = window.visualViewport;
    const update = () => {
      const height = viewport?.height ?? window.innerHeight;
      const width = window.innerWidth;
      if (!resting.current || Math.abs(resting.current.width - width) > 50) resting.current = { height, width };
      if (!composerFocused) {
        // On blur the system keyboard may still be closing. Keep the larger height.
        resting.current.height = Math.max(resting.current.height, height);
        setKeyboardOpen(false);
      } else {
        setKeyboardOpen(isChatKeyboardVisible(height, resting.current.height, viewport?.scale));
      }
    };
    update();
    viewport?.addEventListener('resize', update);
    viewport?.addEventListener('scroll', update);
    window.addEventListener('resize', update);
    return () => {
      viewport?.removeEventListener('resize', update);
      viewport?.removeEventListener('scroll', update);
      window.removeEventListener('resize', update);
    };
  }, [enabled, mobile, threadOpen, composerFocused]);

  return { mobile: enabled && mobile, keyboardOpen: enabled && threadOpen && keyboardOpen };
}
