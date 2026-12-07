/// <reference types="vite/client" />
/**
 * Collects every `*.stories.ts` under packages/ui/src. Nothing is listed by
 * hand: add a stories file beside a component and it appears in the library
 * and in the tests. Vite and Vitest both expand `import.meta.glob`.
 */
import { isStoryFile, storyGroups, type Story, type StoryFile, type StoryGroup } from "./story.ts"

const modules = import.meta.glob<unknown>("../**/*.stories.ts", { eager: true, import: "default" })

const collect = (): ReadonlyArray<StoryFile> => {
  const files: Array<StoryFile> = []
  const seen = new Map<string, string>()
  for (const [path, exported] of Object.entries(modules)) {
    if (!isStoryFile(exported)) {
      throw new Error(`${path}: default-export defineStories({...}).`)
    }
    const other = seen.get(exported.id)
    if (other !== undefined) {
      throw new Error(`${path} and ${other} both define "${exported.id}".`)
    }
    seen.set(exported.id, path)
    files.push(exported)
  }
  return files.sort((a, b) =>
    a.group === b.group
      ? a.title.localeCompare(b.title)
      : storyGroups.indexOf(a.group) - storyGroups.indexOf(b.group)
  )
}

/** Every stories file, ordered by group and then by title. */
export const storyFiles: ReadonlyArray<StoryFile> = collect()

export interface StoryGroupEntry {
  readonly group: StoryGroup
  readonly slug: string
  readonly files: ReadonlyArray<StoryFile>
}

/** The groups that have at least one component, in catalogue order. */
export const storyTree: ReadonlyArray<StoryGroupEntry> = storyGroups.flatMap((group) => {
  const files = storyFiles.filter((file) => file.group === group)
  const first = files[0]
  return first === undefined ? [] : [{ group, slug: first.groupSlug, files }]
})

/** Every export name that at least one stories file covers. */
export const coveredExports: ReadonlySet<string> = new Set(storyFiles.flatMap((file) => file.covers))

export interface ResolvedStory {
  readonly file: StoryFile
  readonly story: Story
}

/**
 * Resolves the parts of a deep link, `/library/:group/:component/:story`.
 * Missing or unknown parts fall back to the first match, so `/library` opens
 * the first story of the first component.
 */
export const resolveStory = (
  group?: string | undefined,
  component?: string | undefined,
  story?: string | undefined
): ResolvedStory | undefined => {
  const inGroup = group === undefined ? storyFiles : storyFiles.filter((file) => file.groupSlug === group)
  const file = (component === undefined ? undefined : inGroup.find((entry) => entry.slug === component)) ??
    inGroup[0] ?? storyFiles[0]
  if (file === undefined) return undefined
  const resolved = file.stories.find((entry) => entry.slug === story) ?? file.stories[0]
  return resolved === undefined ? undefined : { file, story: resolved }
}

export const libraryPath = (file: StoryFile, story?: Story | undefined): string =>
  story === undefined || story === file.stories[0]
    ? `/library/${file.groupSlug}/${file.slug}`
    : `/library/${file.groupSlug}/${file.slug}/${story.slug}`
