import { parseReminderTurn, resolveReminderTime } from '../chat-reminder-intent.js';
import { displayTime } from '../chat-agreement.js';

const guidance = '要我到点找你学习，可以直接说「十分钟后提醒我学英语」。你想约什么时间、学什么？';
const contact =
  /(?:提醒|戳|敲|拍|喊|叫|找|催|督促|通知|联系|监督|检查|追问|问候|问问)(?:一下|一声)?我/gu;
const learning =
  /学(?!校|费)|复习|预习|备考|论文|课件|课程|课本|课文|作业|练习|讲义|笔记|读书|阅读|编程|刷题|解题|背单词|英语|数学|线代|物理/iu;
const indirect =
  /[“”‘’「」『』"'`\r\n]|[假倘]如|假设|如果|要是|比如|举例|例如|造句|改写|润色|翻译|复述|转述|原文|课件里|以下|这句话|怎么(?:说|写|实现|设置)|[他她]说|(?:请|让|告诉)(?:老师|同学|朋友|[他她])|(?:不是|并非|无须|不要|别|不用|不必|不想|取消|停止)|每天|每晚|每日|每周|每隔|工作日|周末/u;
const leadIn =
  /^(?:(?:麻烦你?|请你?|劳驾|帮我|我想请你|我希望你|我想让你|记得|你可以|可以|你能|能不能|能否|你|到时候|到时|在|再|就|来|待会儿?|一会儿?|等下)|[，,：:\s])*$/u;

function contactRequest(text, now, timeZone) {
  const input = text.normalize('NFKC');
  if (
    indirect.test(input) ||
    !learning.test(input) ||
    !/(?:[半零一二两三四五六七八九十百\d])\s*(?:个?小时|分钟|秒|点|时|天后|:\d)|明天|后天|今晚|明早|下午|凌晨/u.test(
      input,
    )
  )
    return null;
  const addressed = [...input.matchAll(contact)];
  if (addressed.length !== 1) return null;
  const prefix = input.slice(0, addressed[0].index);
  if (!leadIn.test(prefix) && resolveReminderTime(prefix, now, timeZone) == null) return null;
  return { input, addressed: addressed[0] };
}

function proposedGoal(text, args, now, timeZone, evidence) {
  if (
    !evidence ||
    !args ||
    typeof args !== 'object' ||
    Array.isArray(args) ||
    Object.keys(args).some((key) => !['timeText', 'goalText'].includes(key))
  )
    return null;
  const { goalText, timeText } = args;
  if (
    typeof goalText !== 'string' ||
    typeof timeText !== 'string' ||
    !goalText.trim() ||
    !timeText.trim() ||
    goalText.length > 200 ||
    timeText.length > 60 ||
    !text.includes(goalText) ||
    !text.includes(timeText) ||
    !learning.test(goalText)
  )
    return null;
  const { input, addressed } = evidence;
  // The speaker must address the companion directly, e.g. “两分钟后戳我一下”.
  const prefix = input.slice(0, addressed.index).replace(timeText.normalize('NFKC'), '');
  if (
    !leadIn.test(prefix) ||
    !input.slice(addressed.index + addressed[0].length).includes(goalText.normalize('NFKC'))
  )
    return null;
  const wakeAt = resolveReminderTime(timeText, now, timeZone);
  return wakeAt == null ? null : { goal: goalText.trim(), wakeAt, timeZone };
}

// Only the student's own message and a pending clarification can supply
// scheduling data. Suggestions extracted by a model require a separate confirmation.
export function createStudyReminderTool({ text, history, now, timeZone }) {
  const intent = parseReminderTurn({ text, history, now, timeZone });
  const evidence = intent ? null : contactRequest(text, now, timeZone);
  return {
    name: 'schedule_study_reminder',
    label: '建立学习约定',
    kind: 'agreement',
    description:
      '学生本人请你到点联系学习时，逐字摘取本条消息的时间和学习内容，发起待确认的学习约定。',
    parameters: {
      type: 'object',
      properties: {
        timeText: {
          type: 'string',
          description: '逐字复制当前用户消息里的时间，如「两分钟后」。',
          minLength: 1,
          maxLength: 60,
        },
        goalText: {
          type: 'string',
          description: '逐字复制学生希望被督促的学习事项，如「看看我那篇论文读得怎么样」。',
          minLength: 1,
          maxLength: 200,
        },
      },
      required: ['timeText', 'goalText'],
      additionalProperties: false,
    },
    requested: Boolean(intent),
    needsProposal: Boolean(evidence),
    run(args) {
      if (!intent) {
        const proposal = proposedGoal(text, args, now, timeZone, evidence);
        if (!proposal) return { text: guidance };
        return {
          text:
            '想约在' +
            displayTime(proposal) +
            '，到时找你「' +
            proposal.goal +
            '」，对吗？回复「确认预约」就会保存，或回复「取消」。',
          reminderProposal: proposal,
        };
      }
      if (intent.status === 'ready') {
        const { goal, wakeAt, timeZone } = intent;
        // The host commits the agreement and its chat receipt together.
        return { text: '', reminderRequest: { goal, wakeAt, timeZone } };
      }
      if (intent.status === 'clarify') return { text: intent.text, reminderDraft: intent.draft };
      return { text: intent.text };
    },
  };
}
