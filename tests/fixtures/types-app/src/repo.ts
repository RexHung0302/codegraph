export class Repo {
  constructor(private readonly value: string) {}

  name(): string {
    return this.value
  }
}

// same name as the method above: a name-based resolver cannot tell them apart
export function name(): string {
  return 'module-level'
}
