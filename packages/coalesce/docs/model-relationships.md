# Model Relationships

Coalesce models declare typed associations (`belongsTo`, `hasOne`, `hasMany`, `belongsToMany`, `hasManyThrough`, and polymorphic `morphTo` / `morphMany`) with explicit eager loading so N+1 query cascades cannot occur silently during view rendering.

## Declaring Relationships

```ts
import { Schema } from "effect"
import { Model } from "@openagentsinc/coalesce/server"

export const User = Model.define("User", {
  schema: Schema.Struct({
    id: Schema.String,
    handle: Schema.String,
    createdAt: Schema.String,
    updatedAt: Schema.String
  }),
  relations: (rel) => ({
    profile: rel.hasOne(() => Profile, { foreignKey: "userId" }),
    posts: rel.hasMany(() => Post, { foreignKey: "userId" }),
    roles: rel.belongsToMany(() => Role, {
      pivotTable: "role_user",
      foreignPivotKey: "user_id",
      relatedPivotKey: "role_id",
      pivotColumns: ["granted_by", "created_at"]
    }),
    postComments: rel.hasManyThrough(() => Comment, () => Post, {
      firstKey: "user_id",
      secondKey: "post_id"
    })
  })
})

export const Profile = Model.define("Profile", {
  schema: Schema.Struct({
    id: Schema.String,
    userId: Schema.String,
    bio: Schema.String
  })
})

export const Role = Model.define("Role", {
  schema: Schema.Struct({
    id: Schema.String,
    name: Schema.String
  })
})

export const Post = Model.define("Post", {
  schema: Schema.Struct({
    id: Schema.String,
    userId: Schema.String,
    title: Schema.String,
    published: Schema.Boolean,
    createdAt: Schema.String,
    updatedAt: Schema.String
  }),
  relations: (rel) => ({
    author: rel.belongsTo(() => User, { foreignKey: "userId" }),
    comments: rel.hasMany(() => Comment, { foreignKey: "postId" }),
    reactions: rel.morphMany(() => Reaction, { morphName: "reactable" })
  })
})

export const Comment = Model.define("Comment", {
  schema: Schema.Struct({
    id: Schema.String,
    postId: Schema.String,
    body: Schema.String
  })
})

export const Reaction = Model.define("Reaction", {
  schema: Schema.Struct({
    id: Schema.String,
    reactableType: Schema.String,
    reactableId: Schema.String,
    emoji: Schema.String
  }),
  relations: (rel) => ({
    reactable: rel.morphTo({
      typeColumn: "reactableType",
      idColumn: "reactableId",
      targets: { post: () => Post, comment: () => Comment }
    })
  })
})
```

## Filtered Eager Loading & Existence Joins

Coalesce ships six composable eager-loading and existence combinators so you can constrain both parent rows and loaded child collections in one typed pass:

| Method | SQL Behavior |
| --- | --- |
| `.with("posts")` | Eager-loads all related `posts` via batched `WHERE user_id IN (...)`. |
| `.withWhere("posts", fn)` | Eager-loads only related `posts` matching `fn` (keeps parents with `0` matching posts). |
| `.withRequired("posts")` | Filters parent rows via `EXISTS (...)` AND eager-loads their `posts`. |
| `.withRequiredWhere("posts", fn)` | Filters parents having at least one `post` matching `fn` AND eager-loads only those matching `posts`. |
| `.withCountWhere("posts", "publishedCount", fn)` | Appends a scalar `SELECT COUNT(*)` subquery count filtered by `fn`. |
| `Model.loadWhere(rows, "comments", fn)` | Post-fetch batched eager load on an already-hydrated array of models. |

```ts
import { Effect } from "effect"
import { Post, User } from "../models/blog.js"

export const listActiveAuthors = Effect.gen(function* () {
  const authors = yield* User.query()
    .withRequiredWhere("posts", (q) => q.where("published", true))
    .withCountWhere("posts", "publishedPostsCount", (q) => q.where("published", true))
    .all()

  const posts = authors.flatMap((u) => u.posts)
  const postsWithRecentComments = yield* Post.loadWhere(posts, "comments", (q) =>
    q.limit(5)
  )

  return { authors, postsWithRecentComments }
})
```

## Many-to-Many Pivot Mutations (`attachMissing` & Writer Pinning)

Pivot mutations (`attach`, `attachMissing`, `detach`, `sync`) **always route to the primary writer connection** and trigger sticky-writer mode. `attachMissing` inserts only absent `(foreignPivotKey, relatedPivotKey)` pairs atomically (`ON CONFLICT DO NOTHING` / `INSERT OR IGNORE`) with typed pivot column values:

```ts
import { Effect } from "effect"
import { User } from "../models/blog.js"

export const grantAdminRoleIdempotently = (userId: string, roleId: string, actorId: string) =>
  Effect.gen(function* () {
    yield* User.pivot(userId, "roles").attachMissing([
      {
        id: roleId,
        pivot: {
          granted_by: actorId,
          created_at: new Date().toISOString()
        }
      }
    ])
  })
```

See [Query Builder](./queries.md) and [Pagination](./pagination.md) for combining eager-loaded relations with cursor pagination.
