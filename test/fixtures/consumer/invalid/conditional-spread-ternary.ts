export function build(label: string | undefined): { label?: string } {
  return {
    ...(label === undefined ? ({} as const) : { label })
  };
}
