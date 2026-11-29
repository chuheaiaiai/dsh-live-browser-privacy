/** Pretty-print the same limited DTO used at the tool execution boundary. */
export function jsonOutput(project = (value) => value) {
  return {
    schema: {},
    render: (_args, value) => [{ type: 'text', text: JSON.stringify(project(value), null, 2) }],
  };
}
