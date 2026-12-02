import { describe, expect, it } from 'vitest';
import { captureState, type CaptureFile } from './capture';

const f = (state: CaptureFile['state'], nodeId?: string): CaptureFile => ({ key: Math.random().toString(), name: 'x', state, ...(nodeId ? { nodeId } : {}) });

describe('captureState', () => {
  it('needs text or files, and no failed file', () => {
    expect(captureState('', []).canSave).toBe(false);
    expect(captureState('  ', []).canSave).toBe(false);
    expect(captureState('Idee', []).canSave).toBe(true);
    expect(captureState('', [f('uploading')]).canSave).toBe(true);
    expect(captureState('Idee', [f('done', 'a'), f('error')])).toMatchObject({ canSave: false, failed: 1 });
  });
  it('counts pending uploads and attaches each stored file once', () => {
    expect(captureState('x', [f('done', 'a'), f('uploading'), f('done', 'a'), f('done', 'b')])).toMatchObject({ pending: 1, ids: ['a', 'b'] });
  });
});
