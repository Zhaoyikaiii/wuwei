package skills

import _ "embed"

//go:embed wuwei-skill/SKILL.md
var Wuwei string

//go:embed wuwei-skill/agents/openai.yaml
var OpenAI string
