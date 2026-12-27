# Prompt

The system prompt behind a call lives in `voice/`. It is sent to Grok when the call starts.

`src/server/prompt.ts` reads every `.md` file in the folder in file-name order, removes HTML comments, trims each
section and joins them with a blank line. Then it fills in the placeholders:

| Placeholder     | Value                                |
| --------------- | ------------------------------------ |
| `{{project}}`   | The project folder's name            |
| `{{directory}}` | The directory OpenCode is working in |

Extra instructions from the `instructions` option are appended under "Additional instructions from the user:".
Conversation history is added after that by the server plugin.

- One concern per file. Number the files to set their order.
- Use `<!-- comments -->` for notes to contributors; they never reach the model.
- `test/prompt.test.ts` fails if the prompt names a `main_*` tool that does not exist.

The `prompt` option replaces the built-in prompt with your own file or folder; relative paths resolve against the
project, and `~` expands to the home directory. If it cannot be read or is empty, the call uses the built-in prompt and
says so in the transcript.
