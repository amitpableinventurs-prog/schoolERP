import { Trash2 } from 'lucide-react'
import AssistantChat from '../../components/AssistantChat.jsx'
import { AiNotice, PageHead, useAiStatus } from '../../components/ui.jsx'
import { useAssistant } from '../../lib/assistant.jsx'

// Full-page view of the assistant chat (the same conversation as the popup).
export default function Assistant() {
  const aiEnabled = useAiStatus()
  const { messages, reset } = useAssistant()
  return (
    <>
      <PageHead title="AI Assistant" subtitle="Ask about anything in the ERP or ask it to do something — in English, Hindi or Hinglish. Changes run only after you confirm.">
        {messages.length > 0 && <button className="btn" onClick={reset}><Trash2 size={15} /> New chat</button>}
      </PageHead>
      <AiNotice enabled={aiEnabled} />
      <AssistantChat />
    </>
  )
}
