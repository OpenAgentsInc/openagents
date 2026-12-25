/**
 * Deterministic English Inflector & SQL Naming Conventions (`#15086`).
 *
 * Inflection word lists and regular expression rules are derived from the
 * Doctrine Project Inflector (`/tmp/laravel-ref/{words,plural,singular}.txt`,
 * MIT License, Copyright (c) 2006-2015 Doctrine Project) and verified 1:1
 * against the canonical 369-pair `runtime/local/coalesce/english.tsv`
 * lexicon (5,690 bytes, SHA-256 `6629a256c362b3f5...`).
 */
import { createHash } from "node:crypto"
import * as fs from "node:fs"
import * as path from "node:path"
import { fileURLToPath } from "node:url"

export const CANONICAL_ENGLISH_TSV_BYTES = 5_690 as const
export const CANONICAL_ENGLISH_TSV_SHA256_PREFIX = "6629a256c362b3f5" as const

const DOCTRINE_WORDS_TXT = `abuse\tabuses
advice
aircraft
alga\talgae
alias\taliases
alumnus\talumni
amoyese
analysis\tanalyses
aquarium\taquaria
art
atlas\tatlases
audio
avalanche\tavalanches
axe\taxes
axis\taxes
bacillus\tbacilli
bacterium\tbacteria
baggage
basis\tbases
beef\tbeefs
bison
blouse\tblouses
borghese
bream
breeches
britches
brother\tbrothers
brownie\tbrownies
buffalo
bureau\tbureaus
bus\tbuses
butter
cache\tcaches
cactus\tcacti
cafe\tcafes
campus\tcampuses
cantus
canvas\tcanvases
carp
categoria\tcategorias
cattle
cave\tcaves
chassis
chateau\tchateaux
child\tchildren
circus\tcircuses
clippers
clothing
coal
cod
coitus
compensation
congoese
contretemps
cookie\tcookies
coreopsis
corps
corpus\tcorpuses
cotton
cow\tcows
crisis\tcrises
criterion\tcriteria
curriculum\tcurricula
curve\tcurves
data
debris
deer
demo\tdemos
diabetes
diagnosis\tdiagnoses
die\tdice
djinn
domino\tdominoes
echo\techoes
education
eland
elk
emoji
emphasis\temphases
epoch\tepochs
equipment
evidence
excuse\texcuses
faroese
feedback
fish
flounder
flour
focus\tfoci
foe\tfoes
foochowese
food
foot\tfeet
fungus\tfungi
furniture
gallows
ganglion\tganglions
gas\tgases
genevese
genie\tgenies
genoese
genus\tgenera
gilbertese
gold
goose\tgeese
graffito\tgraffiti
grave\tgraves
headquarters
herpes
hijinks
hippopotamus\thippopotami
hoax\thoaxes
homework
hoof\thoofs
hottentotese
human\thumans
impatience
information
innings
iris\tirises
is\tare
jackanapes
jeans
jedi
kin
kiplingese
knowledge
kongoese
larva\tlarvae
leaf\tleaves
leather
lens\tlenses
loaf\tloaves
louse\tlice
love
lucchese
luggage
mackerel
maltese
man\tmen
management
medium\tmedia
memorandum\tmemoranda
menu\tmenus
metadata
mews
money
mongoose\tmongooses
moose
motto\tmottoes
mouse\tmice
move\tmoves
mumps
music
mythos\tmythoi
nankingese
neurosis\tneuroses
news
nexus
niasese
niche\tniches
niveau\tniveaux
nucleus\tnuclei
numen\tnumina
nursery\tnurseries
nutrition
oasis\toases
occiput\tocciputs
octopus\toctopuses
offspring
oil
opus\topuses
ox\toxen
pactum\tpacta
passerby\tpassersby
pasta\tpastas
patience
pekingese
penis\tpenises
person\tpeople
phenomenon\tphenomena
piedmontese
pincers
pistoiese
plankton
plateau\tplateaux
pliers
pokemon
police
polish
portuguese
proceedings
progress
rabies
radius\tradii
rain
recommended
related
research
reuse\treuses
rhinoceros
rice
runner-up\trunners-up
safe\tsafes
salmon
sand
sarawakese
save\tsaves
scissors
sea bass
sea-bass
series
sex\tsexes
shavese
shears
sheep
siemens
sieve\tsieves
silk
sku\tskus
slice\tslices
sms
soap
social media
soliloquy\tsoliloquies
son-in-law\tsons-in-law
spam
species
specimen\tspecimens
stadium\tstadiums
staff
status\tstatuses
stimulus\tstimuli
stratum\tstrata
sugar
swine
syllabus\tsyllabi
talent
taxi\ttaxis
taxon\ttaxa
terminus\ttermini
testis\ttestes
thesis\ttheses
thief\tthieves
tooth\tteeth
toothpaste
tornado\ttornadoes
traffic
travel
trilby\ttrilbys
trousers
trout
tuna
turf\tturfs
us
use\tuses
valve\tvalves
vermontese
vinegar
virus\tviri
volcano\tvolcanoes
wave\twaves
weather
wenchowese
wheat
whiting
wildebeest
wildlife
wood
wool
yengeese
zombie\tzombies`

const DOCTRINE_PLURAL_RULES: ReadonlyArray<readonly [RegExp, string]> = [
  [/(.+ware|.+media|trivia|people|children|feet|men|criteria|indices|vertices|matrices|menus)$/i, "$1"],
  [/quiz$/i, "quizzes"],
  [/([ml])ouse$/i, "$1ice"],
  [/(matr|vert|ind)(ix|ex)$/i, "$1ices"],
  [/(x|ch|ss|sh)$/i, "$1es"],
  [/([^aeiouy]|qu)y$/i, "$1ies"],
  [/(hive|gulf)$/i, "$1s"],
  [/([^f])fe$/i, "$1ves"],
  [/([lr])f$/i, "$1ves"],
  [/sis$/i, "ses"],
  [/([ti])um$/i, "$1a"],
  [/taxon$/i, "taxa"],
  [/criterion$/i, "criteria"],
  [/person$/i, "people"],
  [/man$/i, "men"],
  [/child$/i, "children"],
  [/foot$/i, "feet"],
  [/(buffal|her|potat|tomat|volcan)o$/i, "$1oes"],
  [/(alumn|bacill|cact|foc|fung|nucle|radi|stimul|syllab|termin|vir)us$/i, "$1i"],
  [/(us|alias)$/i, "$1es"],
  [/(analys|ax|cris|test|thes)is$/i, "$1es"],
  [/s$/i, "s"],
  [/$/i, "s"]
]

const DOCTRINE_SINGULAR_RULES: ReadonlyArray<readonly [RegExp, string]> = [
  [/(ss|.+media|status|campus|alias|series|news|regatta|sis)$/i, "$1"],
  [/^(clothes|fascia|fuchsia|galleria|mafia|militia|pants|petunia|sepia|trivia|utopia|tights|shorts)$/i, "$1"],
  [/statuses$/i, "status"],
  [/menus$/i, "menu"],
  [/^monies$/i, "money"],
  [/quizzes$/i, "quiz"],
  [/matrices$/i, "matrix"],
  [/(vert|ind)ices$/i, "$1ex"],
  [/aliases$/i, "alias"],
  [/(buffal|her|potat|tomat|volcan)oes$/i, "$1o"],
  [/(alumn|bacill|cact|foc|fung|nucle|radi|stimul|syllab|termin|viri?)i$/i, "$1us"],
  [/([ftw]ax)es$/i, "$1"],
  [/(analys|ax|cris|test|thes)es$/i, "$1is"],
  [/(shoe|slave|ouse)s$/i, "$1"],
  [/oes$/i, "o"],
  [/([^a])uses$/i, "$1us"],
  [/([ml])ice$/i, "$1ouse"],
  [/(x|ch|ss|sh)es$/i, "$1"],
  [/movies$/i, "movie"],
  [/([^aeiouy]|qu)ies$/i, "$1y"],
  [/([lr])ves$/i, "$1f"],
  [/(tive|hive|drive|dive|olive)s$/i, "$1"],
  [/([^fo])ves$/i, "$1fe"],
  [/(analy|diagno|^ba|parenthe|progno|synop|the)ses$/i, "$1sis"],
  [/taxa$/i, "taxon"],
  [/criteria$/i, "criterion"],
  [/([ti])a$/i, "$1um"],
  [/people$/i, "person"],
  [/men$/i, "man"],
  [/children$/i, "child"],
  [/feet$/i, "foot"],
  [/eaus$/i, "eau"],
  [/s$/i, ""]
]

const SINGULAR_TO_PLURAL = new Map<string, string>()
const PLURAL_TO_SINGULAR = new Map<string, string>()

for (const rawLine of DOCTRINE_WORDS_TXT.split("\n")) {
  const line = rawLine.trim()
  if (line.length === 0) continue
  const tab = line.indexOf("\t")
  const sing = tab === -1 ? line : line.slice(0, tab)
  const plur = tab === -1 ? line : line.slice(tab + 1)
  if (!SINGULAR_TO_PLURAL.has(sing)) {
    SINGULAR_TO_PLURAL.set(sing, plur)
  }
  if (!PLURAL_TO_SINGULAR.has(plur)) {
    PLURAL_TO_SINGULAR.set(plur, sing)
  }
}

function matchWordCase(source: string, target: string): string {
  if (target.length === 0) return target
  if (source.length > 1 && source === source.toUpperCase() && /[A-Z]/.test(source)) {
    return target.toUpperCase()
  }
  const first = source[0]
  if (first !== undefined && first === first.toUpperCase() && first !== first.toLowerCase()) {
    return target[0]!.toUpperCase() + target.slice(1)
  }
  return target
}

function splitLastSegment(input: string): readonly [string, string] {
  if (input.length === 0) return ["", ""]
  const lower = input.toLowerCase()
  if (SINGULAR_TO_PLURAL.has(lower) || PLURAL_TO_SINGULAR.has(lower)) {
    return ["", input]
  }
  const delimMatch = /^(.*[_ -])([^_ -]+)$/.exec(input)
  if (delimMatch) {
    return [delimMatch[1] ?? "", delimMatch[2] ?? ""]
  }
  if (input.startsWith("|") && input.length > 1) {
    return ["|", input.slice(1)]
  }
  const camelMatch =
    /^(.*[a-z0-9])([A-Z][a-z0-9]*|[A-Z]+s?)$/.exec(input) ??
    /^([A-Z]+)([A-Z][a-z0-9]+)$/.exec(input)
  if (camelMatch) {
    return [camelMatch[1] ?? "", camelMatch[2] ?? ""]
  }
  return ["", input]
}

function inflectSegment(
  word: string,
  hasPrefix: boolean,
  irregularMap: ReadonlyMap<string, string>,
  rules: ReadonlyArray<readonly [RegExp, string]>,
  direction: "plural" | "singular"
): string {
  if (word.length === 0) return word
  const lower = word.toLowerCase()
  const exact = irregularMap.get(lower)
  if (exact !== undefined) {
    return matchWordCase(word, exact)
  }
  if (hasPrefix && direction === "plural" && /^[A-Z]{2,}$/.test(word) && !word.endsWith("S")) {
    return `${word}s`
  }
  if (direction === "singular" && /^[A-Z]{2,}s$/.test(word)) {
    return word.slice(0, -1)
  }
  for (const [pattern, replacement] of rules) {
    if (pattern.test(lower)) {
      const transformed = lower.replace(pattern, replacement)
      return matchWordCase(word, transformed)
    }
  }
  return word
}

/**
 * Pluralizes an English word, phrase, snake_case identifier, or PascalCase identifier.
 */
export function plural(word: string): string {
  if (word.length === 0) return word
  const [prefix, tail] = splitLastSegment(word)
  return prefix + inflectSegment(tail, prefix.length > 0, SINGULAR_TO_PLURAL, DOCTRINE_PLURAL_RULES, "plural")
}

/**
 * Singularizes an English word, phrase, snake_case identifier, or PascalCase identifier.
 */
export function singular(word: string): string {
  if (word.length === 0) return word
  const [prefix, tail] = splitLastSegment(word)
  return prefix + inflectSegment(tail, prefix.length > 0, PLURAL_TO_SINGULAR, DOCTRINE_SINGULAR_RULES, "singular")
}

/**
 * Converts PascalCase, camelCase, or kebab-case identifiers to `snake_case`
 * while keeping contiguous acronyms grouped (`APIKey` -> `api_key`, `BlogPost` -> `blog_post`).
 */
export function snakeCase(identifier: string): string {
  if (identifier.length === 0) return ""
  return identifier
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1_$2")
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .replace(/[-\s]+/g, "_")
    .toLowerCase()
}

/**
 * Converts `snake_case` or `kebab-case` identifiers to `camelCase`.
 */
export function camelCase(identifier: string): string {
  return identifier.replace(/[_-\s]+([a-zA-Z0-9])/g, (_, ch: string) => ch.toUpperCase())
}

/**
 * Converts `snake_case`, `kebab-case`, or `camelCase` identifiers to `PascalCase`.
 */
export function pascalCase(identifier: string): string {
  const camel = camelCase(identifier)
  return camel.length === 0 ? "" : camel[0]!.toUpperCase() + camel.slice(1)
}

/**
 * Derives the canonical SQL table name for a model (`Chirp` -> `chirps`,
 * `BlogPost` -> `blog_posts`, `APIKey` -> `api_keys`, `Person` -> `people`).
 */
export function tableName(modelName: string): string {
  const snaked = snakeCase(modelName.trim())
  return plural(snaked)
}

/**
 * Derives the default foreign key column name for a model (`User` -> `user_id`, `BlogPost` -> `blog_post_id`).
 */
export function foreignKeyName(modelName: string): string {
  return `${singular(snakeCase(modelName.trim()))}_id`
}

export interface CanonicalEnglishLexiconInfo {
  readonly filePath: string
  readonly byteLength: number
  readonly sha256: string
  readonly pairs: ReadonlyArray<readonly [string, string]>
}

export function resolveCanonicalEnglishTsvPath(): string {
  const here = path.dirname(fileURLToPath(import.meta.url))
  return path.resolve(here, "../../../../runtime/local/coalesce/english.tsv")
}

export function loadCanonicalEnglishLexicon(
  customPath?: string | undefined
): CanonicalEnglishLexiconInfo {
  const filePath = customPath ?? resolveCanonicalEnglishTsvPath()
  const rawBytes = fs.readFileSync(filePath)
  const sha256 = createHash("sha256").update(rawBytes).digest("hex")
  const text = rawBytes.toString("utf8")
  const pairs: Array<readonly [string, string]> = []
  for (const line of text.split("\n")) {
    if (line.length === 0) continue
    const tab = line.indexOf("\t")
    if (tab === -1) continue
    pairs.push([line.slice(0, tab), line.slice(tab + 1)])
  }
  return {
    filePath,
    byteLength: rawBytes.byteLength,
    sha256,
    pairs
  }
}

export const Inflector = {
  plural,
  singular,
  snakeCase,
  camelCase,
  pascalCase,
  tableName,
  foreignKeyName,
  loadCanonicalEnglishLexicon,
  resolveCanonicalEnglishTsvPath,
  CANONICAL_ENGLISH_TSV_BYTES,
  CANONICAL_ENGLISH_TSV_SHA256_PREFIX
} as const
