import { initialState, STORAGE_KEY } from './study.js';

function load() {
  const raw = localStorage.getItem(STORAGE_KEY);
  if (!raw) return initialState();
  const state = JSON.parse(raw);
  if (state.version !== 1 || ![state.tasks, state.sessions, state.messages].every(Array.isArray)) {
    throw new Error('学习记录格式无法读取，请检查浏览器存储。');
  }
  return state;
}

export function readState() {
  return load();
}

export async function updateState(change) {
  const write = () => {
    const fresh = load();
    const result = change(fresh);
    fresh.messages = fresh.messages.slice(-160);
    localStorage.setItem(STORAGE_KEY, JSON.stringify(fresh));
    return { state: fresh, result };
  };
  return navigator.locks ? navigator.locks.request(STORAGE_KEY, write) : write();
}
