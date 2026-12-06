import { modelConfigured } from './coach.js';
import { makeInvitation } from './study-policy.js';
import { runOpenDotDecision } from './opendot-decision.js';

export async function chooseInvitation(agreement, context, env = {}) {
  // A deleted source must never make a previously accepted study time unusable.
  if (agreement.source && context.documents?.stat) {
    try {
      context.documents.stat(agreement.source.documentId);
    } catch (error) {
      if (error.status !== 404) throw error;
      agreement = { ...agreement, source: null };
    }
  }
  const notes = context.recentNotes || [];
  if (
    context.followUp &&
    Number.isFinite(context.lastInvitationAt) &&
    notes.some(
      (n) => n.modifiedAt > context.lastInvitationAt && n.modifiedAt >= context.due - 15 * 60_000,
    )
  )
    return { action: 'wait', mode: 'recent-note' };
  if (!modelConfigured(env))
    return { action: 'invite', text: makeInvitation(agreement, context), mode: 'local' };
  try {
    let hasSourceText = false;
    const text = await runOpenDotDecision(
      context.databasePath,
      {
        goal: agreement.goal,
        material: agreement.material.slice(0, 4000),
        ...(agreement.annotation
          ? {
              markedPassage: agreement.annotation.quote,
              studentQuestion: agreement.annotation.stuck,
            }
          : {}),
        ...(agreement.source
          ? { agreedSource: { name: agreement.source.name, label: agreement.source.label } }
          : {}),
        ...(agreement.exercisePrompt ? { scheduledPractice: agreement.exercisePrompt } : {}),
        tone: agreement.tone,
        wakeAt: new Date(context.due).toISOString(),
        timeZone: agreement.timeZone,
        occasion: context.followUp ? '约定范围内的最后一次跟进' : '约定时间已到',
        lastConfirmedStop: context.lastStop,
        ...(context.learningMemories?.length
          ? {
              learningMemories: context.learningMemories.map(({ kind, topic, text }) => ({
                kind,
                topic,
                text,
              })),
            }
          : {}),
        recentMessages: context.recentMessages,
        ...(notes.length
          ? {
              recentNoteEdits: notes.map(({ title, modifiedAt, heading }) => ({
                title,
                fileModifiedAt: new Date(modifiedAt).toISOString(),
                ...(heading ? { heading } : {}),
              })),
            }
          : {}),
        studentWriting: agreement.writing?.slice(-1000),
        preparedDraft: context.draft?.slice(0, 1500),
      },
      env,
      agreement.source && context.documents
        ? async () => {
            const part = await context.documents.read(
              agreement.source.documentId,
              agreement.source.index,
            );
            hasSourceText = Boolean(part.text?.trim());
            return part;
          }
        : undefined,
    );
    const decision = JSON.parse(text.trim().replace(/^```(?:json)?\s*|\s*```$/gi, ''));
    if (decision.action === 'wait') return { action: 'wait', mode: 'model' };
    if (decision.action === 'invite' && typeof decision.text === 'string' && decision.text.trim()) {
      if (agreement.source && !hasSourceText)
        return { action: 'invite', text: makeInvitation(agreement, context), mode: 'local' };
      return { action: 'invite', text: decision.text.trim().slice(0, 450), mode: 'model' };
    }
  } catch {
    // Model exceptions can contain supplier headers or private user text.
  }
  return { action: 'wait', mode: 'unavailable' };
}
