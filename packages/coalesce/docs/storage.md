# File Storage

Coalesce's `Storage` service (`storage.ts` in `@openagentsinc/coalesce/server`) provides a unified Effect API across **`local`** POSIX disks and **`s3`**-compatible object stores (AWS S3, Cloudflare R2, MinIO, Google Cloud Storage XML/JSON interop) with kernel-level path and symlink confinement.

## Symlink-Safe Local Confinement (`openInRoot` / `O_NOFOLLOW`)

Naive `path.resolve(root, userPath).startsWith(root)` checks are vulnerable to time-of-check-to-time-of-use (`TOCTOU`) symlink swaps and intermediate directory symlinks pointing outside the storage root.

Coalesce's `local` disk driver enforces **`openInRoot` (`O_NOFOLLOW` + component-by-component directory descriptor traversal)**:
1. Rejects empty paths, leading `/`, null bytes (`\0`), backslashes (`\`), and `.` / `..` segments upfront.
2. Walks each path segment relative to the opened root directory descriptor using `O_NOFOLLOW` (and `RESOLVE_BENEATH` / `O_DIRECTORY` where supported by the OS kernel).
3. Fails immediately with `StorageError("symlink_escaped" | "invalid_path")` if **any** intermediate directory or leaf file is a symbolic link—guaranteeing local reads, writes, and `public/` asset serving can never escape the configured root directory.

## Configuring Disks

```ts
import type { StorageConfig } from "@openagentsinc/coalesce/server"

export const storageConfig: StorageConfig = {
  defaultDisk: "private",
  disks: {
    private: {
      driver: "local",
      root: "./storage/app/private"
    },
    publicAssets: {
      driver: "local",
      root: "./storage/app/public",
      publicUrlPrefix: "/storage"
    },
    artifacts: {
      driver: "s3",
      bucket: "oa-coalesce-artifacts",
      region: "us-east-1",
      endpoint: "https://s3.us-east-1.amazonaws.com",
      // Isolated per-disk credential provider (no global process env mutation)
      credentialsProvider: async () => ({
        accessKeyId: "AKIA_EXAMPLE",
        secretAccessKey: "ExampleRoleSecret",
        sessionToken: "ExampleSessionToken"
      })
    }
  }
}
```

## Reading, Streaming & Presigned URLs

```ts
import { Duration, Effect, Stream } from "effect"
import { Storage } from "@openagentsinc/coalesce/server"

export const archiveAndSignReport = (accountId: string, csvLines: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const storage = yield* Storage
    const disk = storage.disk("artifacts")
    const key = `reports/${accountId}/usage-2026-12.csv`

    // Stream chunks without buffering multi-hundred-MB exports in a single ArrayBuffer
    const byteStream = Stream.fromIterable(csvLines).pipe(
      Stream.map((line) => new TextEncoder().encode(`${line}\n`))
    )
    yield* disk.putStream(key, byteStream, {
      contentType: "text/csv; charset=utf-8",
      cacheControl: "private, max-age=0, no-transform"
    })

    // Generate a 10-minute temporary presigned GET URL (S3 SigV4 or local HMAC signedUrl)
    const downloadUrl = yield* disk.temporaryUrl(key, {
      expiresIn: Duration.minutes(10),
      responseContentDisposition: 'attachment; filename="usage-2026-12.csv"'
    })

    return { key, downloadUrl }
  })

export const readConfinedLocalNote = (noteId: string) =>
  Effect.gen(function* () {
    const storage = yield* Storage
    const bytes = yield* storage.disk("private").getBytes(`notes/${noteId}.txt`)
    return new TextDecoder().decode(bytes)
  })
```

In tests, `Storage.memoryDiskLayer()` backs named disks with an in-memory byte map that still enforces identical `isValidStoragePath` and symlink-rejection contracts.

See [Requests](./requests.md) for multipart `UploadedFile` MIME sniffing and [Responses](./responses.md) for `ctx.download`.
