export const RUNTIME_CONFIG_CHANGED: 'vssaros-memory:runtime-config-changed'

/** Conditional tab registration and its owned disposal handle. */
export interface TodoTabLifecycle {
	setEnabled(next: boolean): void
	refresh(): void
	dispose(): void
	enabled(): boolean
}

export function createTodoTabLifecycle(register: () => () => void): TodoTabLifecycle
