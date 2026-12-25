import { Factory } from "@openagentsinc/coalesce/server"
import { Chirp } from "../../src/models/Chirp.ts"

export const ChirpFactory = Factory.define(Chirp, (faker) => {
  const timestamp = faker.isoTimestamp()
  return {
    id: `chp_${faker.uuid()}`,
    authorId: `usr_${faker.uuid()}`,
    authorHandle: `@${faker.username()}`,
    body: faker.sentence({ maxWords: 14 }),
    createdAt: timestamp,
    updatedAt: timestamp
  }
})
