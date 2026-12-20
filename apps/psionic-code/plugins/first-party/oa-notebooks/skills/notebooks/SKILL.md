---
name: notebooks
description: Read and edit Jupyter .ipynb notebooks (nbformat v4 and v3, cell_id, cell_number, markdown/code cells, execution counts, and MIME outputs) with notebook_read and notebook_edit.
---

# Jupyter Notebook Tools (`notebook_read`, `notebook_edit`)

Use `psionic/oa-notebooks` whenever inspecting or modifying `.ipynb` Jupyter notebooks:

1. **Read Cells & Outputs (`notebook_read`)**: Parses `nbformat` v4 and v3 `.ipynb` JSON via opaque `fsHandleId`, rendering markdown/code cells, `In[n]`/`Out[n]` execution counts, ANSI-stripped tracebacks, and compact `[image/png: ~N bytes]` summaries instead of dumping raw JSON blobs.
2. **Safe Cell Mutation (`notebook_edit`)**: Supports `replace`, `insert`, and `delete` by `cell_id` or 0-based `cell_number`, preserving indentation, metadata, unique `nbformat >= 4.5` cell IDs, and compensating rollback.
