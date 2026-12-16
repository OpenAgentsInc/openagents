export interface PlaygroundCodeSnippetOptions {
  readonly lang: "ts" | "py" | "curl"
  readonly modelId: string
  readonly effectiveModelId: string
  readonly mode: "chat" | "completions"
  readonly supportsReasoning: boolean
  readonly systemPrompt: string
  readonly reasoningEffort: string
  readonly maxTokensValue: number | null
  readonly webSearch: boolean
  readonly temperature: number
  readonly topP: number
  readonly stopList: ReadonlyArray<string>
  readonly logprobsEnabled: boolean
  readonly lastUserText: string
}

export const formatPlaygroundCodeSnippet = (
  opts: PlaygroundCodeSnippetOptions
): { readonly language: string; readonly code: string } => {
  const {
    lang,
    modelId,
    effectiveModelId,
    mode,
    supportsReasoning,
    systemPrompt,
    reasoningEffort,
    maxTokensValue,
    webSearch,
    temperature,
    topP,
    stopList,
    logprobsEnabled,
    lastUserText
  } = opts
  const userMsg =
    lastUserText.trim().length > 0 ? lastUserText.trim() : "Hello from OpenAgents Playground."
  const sysTrim = systemPrompt.trim()
  const tempRounded = Number(temperature.toFixed(2))
  const topPRounded = Number(topP.toFixed(2))

  if (mode === "completions") {
    if (lang === "py") {
      const lines = [
        `from openai import OpenAI`,
        `import os`,
        ``,
        `client = OpenAI(`,
        `    base_url="https://openagents.com/api/v1",`,
        `    api_key=os.environ["OPENAGENTS_API_KEY"],`,
        `    default_headers={"X-OA-Playground-ZDR": "1"},`,
        `)`,
        ``,
        `response = client.completions.create(`,
        `    model=${JSON.stringify(effectiveModelId)},`,
        `    prompt=${JSON.stringify(userMsg)},`,
        `    temperature=${tempRounded},`,
        `    top_p=${topPRounded},`,
        ...(maxTokensValue !== null ? [`    max_tokens=${maxTokensValue},`] : []),
        ...(stopList.length > 0 ? [`    stop=${JSON.stringify(stopList)},`] : []),
        ...(logprobsEnabled ? [`    logprobs=5,`] : []),
        `)`,
        `print(response.choices[0].text)`
      ]
      return { language: "python", code: lines.join("\n") }
    }

    if (lang === "curl") {
      const payload: Record<string, unknown> = {
        model: effectiveModelId,
        prompt: userMsg,
        temperature: tempRounded,
        top_p: topPRounded,
        ...(maxTokensValue !== null ? { max_tokens: maxTokensValue } : {}),
        ...(stopList.length > 0 ? { stop: stopList } : {}),
        ...(logprobsEnabled ? { logprobs: 5 } : {})
      }
      return {
        language: "bash",
        code: [
          `curl -sS https://openagents.com/api/v1/completions \\`,
          `  -H "Authorization: Bearer $OPENAGENTS_API_KEY" \\`,
          `  -H "Content-Type: application/json" \\`,
          `  -H "X-OA-Playground-ZDR: 1" \\`,
          `  -d '${JSON.stringify(payload, null, 2)}'`
        ].join("\n")
      }
    }

    const lines = [
      `import OpenAI from "openai"`,
      ``,
      `const client = new OpenAI({`,
      `  baseURL: "https://openagents.com/api/v1",`,
      `  apiKey: process.env.OPENAGENTS_API_KEY,`,
      `  defaultHeaders: { "X-OA-Playground-ZDR": "1" }`,
      `})`,
      ``,
      `const response = await client.completions.create({`,
      `  model: ${JSON.stringify(effectiveModelId)},`,
      `  prompt: ${JSON.stringify(userMsg)},`,
      `  temperature: ${tempRounded},`,
      `  top_p: ${topPRounded},`,
      ...(maxTokensValue !== null ? [`  max_tokens: ${maxTokensValue},`] : []),
      ...(stopList.length > 0 ? [`  stop: ${JSON.stringify(stopList)},`] : []),
      ...(logprobsEnabled ? [`  logprobs: 5,`] : []),
      `})`,
      ``,
      `console.log(response.choices[0]?.text)`
    ]
    return { language: "typescript", code: lines.join("\n") }
  }

  const isOpenCodeModel = modelId.startsWith("opencode/")
  const snippetModelId = isOpenCodeModel ? modelId.slice("opencode/".length) : effectiveModelId
  const snippetBaseUrl = isOpenCodeModel
    ? "https://opencode.ai/inference/openai/v1"
    : "https://openagents.com/api/v1"
  const snippetEnvKey = isOpenCodeModel ? "OPENCODE_API_KEY" : "OPENAGENTS_API_KEY"
  const snippetHeaderLinePy = isOpenCodeModel
    ? `    default_headers={"x-opencode-session": "ses_playground"},`
    : `    default_headers={"X-OA-Playground-ZDR": "1"},`
  const snippetHeaderLineTs = isOpenCodeModel
    ? `  defaultHeaders: { "x-opencode-session": "ses_playground" }`
    : `  defaultHeaders: { "X-OA-Playground-ZDR": "1" }`
  const snippetHeaderLineCurl = isOpenCodeModel
    ? `  -H "x-opencode-session: ses_playground" \\`
    : `  -H "X-OA-Playground-ZDR: 1" \\`

  if (lang === "py") {
    const lines = [
      `from openai import OpenAI`,
      `import os`,
      ``,
      `client = OpenAI(`,
      `    base_url=${JSON.stringify(snippetBaseUrl)},`,
      `    api_key=os.environ[${JSON.stringify(snippetEnvKey)}],`,
      snippetHeaderLinePy,
      `)`,
      ``,
      `response = client.chat.completions.create(`,
      `    model=${JSON.stringify(snippetModelId)},`,
      ...(supportsReasoning ? [`    reasoning_effort=${JSON.stringify(reasoningEffort)},`] : []),
      ...(maxTokensValue !== null ? [`    max_tokens=${maxTokensValue},`] : []),
      ...(!isOpenCodeModel && webSearch ? [`    extra_body={"web_search": True},`] : []),
      `    messages=[`,
      ...(sysTrim.length > 0
        ? [`        {"role": "system", "content": ${JSON.stringify(sysTrim)}},`]
        : []),
      `        {"role": "user", "content": ${JSON.stringify(userMsg)}},`,
      `    ],`,
      `)`,
      `print(response.choices[0].message.content)`
    ]
    return { language: "python", code: lines.join("\n") }
  }

  if (lang === "curl") {
    const payload: Record<string, unknown> = {
      model: snippetModelId,
      ...(supportsReasoning ? { reasoning_effort: reasoningEffort } : {}),
      ...(maxTokensValue !== null ? { max_tokens: maxTokensValue } : {}),
      ...(!isOpenCodeModel && webSearch ? { web_search: true } : {}),
      messages: [
        ...(sysTrim.length > 0 ? [{ role: "system", content: sysTrim }] : []),
        { role: "user", content: userMsg }
      ]
    }
    return {
      language: "bash",
      code: [
        `curl -sS ${snippetBaseUrl}/chat/completions \\`,
        `  -H "Authorization: Bearer $${snippetEnvKey}" \\`,
        `  -H "Content-Type: application/json" \\`,
        snippetHeaderLineCurl,
        `  -d '${JSON.stringify(payload, null, 2)}'`
      ].join("\n")
    }
  }

  const lines = [
    `import OpenAI from "openai"`,
    ``,
    `const client = new OpenAI({`,
    `  baseURL: ${JSON.stringify(snippetBaseUrl)},`,
    `  apiKey: process.env.${snippetEnvKey},`,
    snippetHeaderLineTs,
    `})`,
    ``,
    `const response = await client.chat.completions.create({`,
    `  model: ${JSON.stringify(snippetModelId)},`,
    ...(supportsReasoning ? [`  reasoning_effort: ${JSON.stringify(reasoningEffort)},`] : []),
    ...(maxTokensValue !== null ? [`  max_tokens: ${maxTokensValue},`] : []),
    ...(!isOpenCodeModel && webSearch ? [`  web_search: true,`] : []),
    `  messages: [`,
    ...(sysTrim.length > 0
      ? [`    { role: "system", content: ${JSON.stringify(sysTrim)} },`]
      : []),
    `    { role: "user", content: ${JSON.stringify(userMsg)} }`,
    `  ]`,
    `})`,
    ``,
    `console.log(response.choices[0]?.message.content)`
  ]
  return { language: "typescript", code: lines.join("\n") }
}
