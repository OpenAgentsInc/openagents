import { Factory } from "@openagentsinc/coalesce/server"
import { Chirp } from "../../src/models/Chirp.ts"

export const ChirpFactory = Factory.define(Chirp, ({ faker }) => ({
  id: `chp_${faker.uuid()}`,
  authorId: `usr_${faker.uuid()}`,
  authorHandle: `@${faker.handle()}`,
  body: faker.sentence(10)
}))
