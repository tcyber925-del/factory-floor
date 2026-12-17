import { describe, expect, it } from 'vitest';
import {
  DEFAULT_HARNESS,
  DEFAULT_MODEL,
  draftFromAgent,
  modelSelectionPatch,
} from '../../src/web/lib/agent-draft';
import type { Agent } from '../../src/web/lib/types';

function agent(overrides: Partial<Agent> = {}): Agent {
  return {
    id: 'agt_01M8',
    uid: '6f1c2a54-3f6b-4f7e-9d1a-2b3c4d5e6f70',
    factoryId: 'fac_01M8',
    name: 'implementer',
    displayName: 'Implementer',
    agentType: 'IMPLEMENT',
    description: '',
    instructions: 'Write the change.',
    model: null,
    harness: null,
    authSecretId: null,
    runnerId: null,
    runnerName: null,
    environmentId: null,
    environmentName: null,
    enabled: true,
    isDefault: false,
    settings: {},
    metadata: {},
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

describe('agent model/harness draft', () => {
  it('saves an inherited agent with both sides null instead of pinning a model', () => {
    const draft = draftFromAgent(agent());
    expect(draft.mode).toBe('inherit');

    const patch = modelSelectionPatch(draft.mode, draft.model, draft.harness);
    expect(patch).toEqual({ model: null, harness: null });
  });

  it('opens a model agent in model mode and sends only the model side', () => {
    const draft = draftFromAgent(agent({ model: 'gpt-5' }));
    expect(draft.mode).toBe('model');

    const patch = modelSelectionPatch(draft.mode, draft.model, draft.harness);
    expect(patch).toEqual({ model: 'gpt-5' });
    expect(patch).not.toHaveProperty('harness');
  });

  it('opens a harness agent in harness mode and sends only the harness side', () => {
    const draft = draftFromAgent(agent({ harness: 'openhands' }));
    expect(draft.mode).toBe('harness');

    const patch = modelSelectionPatch(draft.mode, draft.model, draft.harness);
    expect(patch).toEqual({ harness: 'openhands' });
    expect(patch).not.toHaveProperty('model');
  });

  it('sends the other side alone when the user switches mode', () => {
    const inherited = draftFromAgent(agent());
    expect(modelSelectionPatch('model', inherited.model, inherited.harness)).toEqual({
      model: DEFAULT_MODEL,
    });
    expect(modelSelectionPatch('harness', inherited.model, inherited.harness)).toEqual({
      harness: DEFAULT_HARNESS,
    });

    const modeled = draftFromAgent(agent({ model: 'gpt-5' }));
    expect(modelSelectionPatch('harness', modeled.model, modeled.harness)).toEqual({
      harness: DEFAULT_HARNESS,
    });
  });

  it('clears both sides when the user switches back to inherit', () => {
    const modeled = draftFromAgent(agent({ model: 'gpt-5' }));
    expect(modelSelectionPatch('inherit', modeled.model, modeled.harness)).toEqual({
      model: null,
      harness: null,
    });
  });
});
