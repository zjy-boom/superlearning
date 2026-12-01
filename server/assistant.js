import { runToolTurn } from './tool-harness.js';

export async function answerQuestion(input, history, env, skillInstructions) {
  const reply = await runToolTurn({ input, history, env, skillInstructions });
  return reply.text;
}
