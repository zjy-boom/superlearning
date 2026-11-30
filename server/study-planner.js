import { modelConfigured } from './coach.js';
import { makeInvitation } from './study-policy.js';
import { runOpenDotDecision } from './opendot-decision.js';

export async function chooseInvitation(agreement, context, env = {}) {
  if (!modelConfigured(env))
    return { action: 'invite', text: makeInvitation(agreement, context), mode: 'local' };
  try {
    const text = await runOpenDotDecision(
      context.databasePath,
      {
        goal: agreement.goal,
        material: agreement.material.slice(0, 4000),
        ...(agreement.exercisePrompt ? { scheduledPractice: agreement.exercisePrompt } : {}),
        tone: agreement.tone,
        wakeAt: new Date(context.due).toISOString(),
        timeZone: agreement.timeZone,
        occasion: context.followUp ? '约定范围内的最后一次跟进' : '约定时间已到',
        lastConfirmedStop: context.lastStop,
        recentMessages: context.recentMessages,
        studentWriting: agreement.writing?.slice(-1000),
        preparedDraft: context.draft?.slice(0, 1500),
      },
      env,
    );
    const decision = JSON.parse(text.trim().replace(/^```(?:json)?\s*|\s*```$/gi, ''));
    if (decision.action === 'wait') return { action: 'wait', mode: 'model' };
    if (decision.action === 'invite' && typeof decision.text === 'string' && decision.text.trim())
      return { action: 'invite', text: decision.text.trim().slice(0, 450), mode: 'model' };
  } catch {
    // Model exceptions can contain supplier headers or private user text.
  }
  return { action: 'wait', mode: 'unavailable' };
}
