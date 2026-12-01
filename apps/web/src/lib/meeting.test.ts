import { describe, expect, it } from 'vitest';
import { extensionFor, fmtClock, MarkBatcher, pickRecorderMime, simplifyStroke, snippetUrl, speakerNumbers, strokeHit, widthFor, type InkPoint } from './meeting';

describe('meeting page helpers', () => {
  it('picks webm/opus, falls back to mp4 on Safari', () => {
    expect(pickRecorderMime(() => true)).toBe('audio/webm;codecs=opus');
    expect(pickRecorderMime((m) => m.startsWith('audio/mp4'))).toBe('audio/mp4;codecs=mp4a.40.2');
    expect(pickRecorderMime(() => false)).toBe('');
    expect(extensionFor('audio/mp4')).toBe('m4a');
    expect(extensionFor('audio/webm;codecs=opus')).toBe('webm');
  });

  it('formats the timer', () => {
    expect(fmtClock(0)).toBe('0:00');
    expect(fmtClock(75.9)).toBe('1:15');
    expect(fmtClock(3725)).toBe('1:02:05');
  });

  it('simplifies strokes and keeps the ends', () => {
    const pts: InkPoint[] = [[0, 0, 0.5, 0], [0.5, 0, 0.5, 8], [1, 0, 0.5, 16], [3, 0, 0.5, 24], [3.2, 0, 0.5, 32]];
    expect(simplifyStroke(pts).map((p) => p[0])).toEqual([0, 3, 3.2]);
  });

  it('hit-tests strokes along their segments', () => {
    const pts: InkPoint[] = [[0, 0, 0.5, 0], [100, 0, 0.5, 10]];
    expect(strokeHit(pts, 50, 3, 5)).toBe(true);
    expect(strokeHit(pts, 50, 9, 5)).toBe(false);
    expect(strokeHit([[10, 10, 0.5, 0]], 12, 10, 5)).toBe(true);
  });

  it('scales width with pressure', () => {
    expect(widthFor(2, 0)).toBeCloseTo(widthFor(2, 0.5));
    expect(widthFor(2, 1)).toBeGreaterThan(widthFor(2, 0.2));
  });

  it('re-queues a failed batch and sends it with the next flush', async () => {
    const sent: number[][] = [];
    let fail = true;
    const b = new MarkBatcher<number>(async (batch) => {
      if (fail) throw new Error('offline');
      sent.push(batch);
    }, 2);
    b.add(1);
    b.add(2);
    b.add(3);
    expect(await b.flush()).toBe(false);
    expect(b.pending).toBe(3);
    fail = false;
    await b.flush();
    await b.flush();
    expect(sent).toEqual([[1, 2], [3]]);
  });

  it('numbers unnamed speakers by first appearance; builds snippet URLs', () => {
    expect([...speakerNumbers([{ label: 'B' }, { label: null }, { label: 'A' }, { label: 'B' }])]).toEqual([['B', 1], ['A', 2]]);
    expect(snippetUrl('r1', 12, 20)).toBe('/api/nodes/r1/file#t=12.0,20.0');
  });
});
