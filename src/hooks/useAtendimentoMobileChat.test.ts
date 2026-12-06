// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { isChatKeyboardVisible, useAtendimentoMobileChat } from './useAtendimentoMobileChat';

afterEach(() => vi.unstubAllGlobals());

describe('mobile composer height', () => {
  it('ignores small browser chrome movement and pinch zoom', () => {
    expect(isChatKeyboardVisible(710, 780)).toBe(false);
    expect(isChatKeyboardVisible(490, 780, 1.5)).toBe(false);
    expect(isChatKeyboardVisible(480, 780)).toBe(true);
  });

  it('detects keyboard on a pilot chat and returns to regular navigation after blur', () => {
    vi.stubGlobal('innerWidth', 390);
    const viewport = Object.assign(new EventTarget(), { height: 780, scale: 1 });
    vi.stubGlobal('visualViewport', viewport);
    vi.stubGlobal('matchMedia', () => ({ matches: true }));
    const { result, rerender } = renderHook(({ focused, pilot }) => useAtendimentoMobileChat(pilot, true, focused),
      { initialProps: { focused: false, pilot: true } });
    expect(result.current).toEqual({ mobile: true, keyboardOpen: false });
    rerender({ focused: true, pilot: true });
    act(() => { viewport.height = 490; viewport.dispatchEvent(new Event('resize')); });
    expect(result.current.keyboardOpen).toBe(true);
    rerender({ focused: false, pilot: true });
    expect(result.current.keyboardOpen).toBe(false);
    rerender({ focused: true, pilot: false });
    expect(result.current).toEqual({ mobile: false, keyboardOpen: false });
  });
});
