// Firm reason: 6 (Focused @effect/ui view helper rendering interactive QuestionCard prompts above the Desktop composer dock)
import type { Html } from "effect/ui/html"
import { QuestionCard } from "@openagentsinc/ui/ai"
import type { AppModel, AppPendingQuestion } from "../schemas.ts"
import { AppMsg } from "../msg.ts"

export const selectActivePendingQuestions = (
  model: AppModel
): ReadonlyArray<AppPendingQuestion> =>
  model.pendingQuestions.filter(
    (q) =>
      !q.conversationId ||
      !model.conversationId ||
      q.conversationId === model.conversationId
  )

export const renderPendingQuestionsStrip = (
  h: Html.H<AppMsg>,
  model: AppModel,
  activePendingQuestions: ReadonlyArray<AppPendingQuestion>
) => {
  if (activePendingQuestions.length === 0) return null
  return h.div
    .key("app-pending-questions")
    .class("mb-2.5 flex w-full flex-col gap-2")
    .attrs({ "data-testid": "app-pending-questions" })
    .children(
      ...activePendingQuestions.map((question) => {
        const qError = model.questionErrors[question.id]
        return QuestionCard(h, {
          key: `question-${question.id}`,
          props: {
            questionId: question.id,
            sessionId: question.sessionId,
            title: question.title,
            fields: [...question.fields],
            submitting: model.questionSubmittingId === question.id,
            ...(qError !== undefined ? { error: qError } : {}),
            testId: `app-question-card-${question.id}`
          },
          onEmit: {
            Submitted: ({ questionId, sessionId, answerJson }) =>
              AppMsg.QuestionSubmitted({
                id: questionId,
                sessionId,
                answerJson
              }),
            Cancelled: ({ questionId, sessionId }) =>
              AppMsg.QuestionCancelled({
                id: questionId,
                sessionId
              })
          }
        })
      })
    )
}
