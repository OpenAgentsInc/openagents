import type { Meta, StoryObj } from "@openagentsinc/storybook-effect-ui"
import {
  makeOfficeAndPdfStoryTarget,
  type OfficeAndPdfStoryArgs
} from "../../src/canvases/OfficeAndPdfViewers.ts"

const meta: Meta<OfficeAndPdfStoryArgs> = {
  title: "Canvases & Viewers/Document, Sheet, Slide & PDF Viewers",
  tags: ["autodocs"],
  parameters: {
    layout: "fullscreen"
  },
  render: () => makeOfficeAndPdfStoryTarget(),
  args: {
    activeViewer: "pdf",
    activeCitationId: 1,
    activeSheet: "economics",
    activeSlideIndex: 0,
    speakerNotesOpen: true
  },
  argTypes: {
    activeViewer: {
      control: { type: "select" },
      options: ["pdf", "xlsx", "pptx", "docx"],
      description: "Active native Darklit document/office/PDF viewer"
    },
    activeCitationId: {
      control: { type: "select" },
      options: [1, 2, 3],
      description: "Focused PDF citation bounding-box overlay ([1], [2], or [3])"
    },
    activeSheet: {
      control: { type: "select" },
      options: ["economics", "fleet", "pricing"],
      description: "Active .xlsx workbook tab"
    },
    activeSlideIndex: {
      control: { type: "range", min: 0, max: 4, step: 1 },
      description: "Active .pptx slide index (0..4)"
    },
    speakerNotesOpen: {
      control: { type: "boolean" },
      description: "Show presenter speaker notes beneath the 16:9 stage"
    }
  }
}

export default meta
type Story = StoryObj<OfficeAndPdfStoryArgs>

export const PdfCitationBoundingBoxViewer: Story = {
  args: {
    activeViewer: "pdf",
    activeCitationId: 2,
    activeSheet: "economics",
    activeSlideIndex: 0,
    speakerNotesOpen: true
  }
}

export const SpreadsheetFormulaGridViewer: Story = {
  args: {
    activeViewer: "xlsx",
    activeCitationId: 1,
    activeSheet: "economics",
    activeSlideIndex: 0,
    speakerNotesOpen: true
  }
}

export const SlideDeckFilmstripPlayer: Story = {
  args: {
    activeViewer: "pptx",
    activeCitationId: 1,
    activeSheet: "economics",
    activeSlideIndex: 0,
    speakerNotesOpen: true
  }
}

export const FormattedDocxOutlineReader: Story = {
  args: {
    activeViewer: "docx",
    activeCitationId: 1,
    activeSheet: "economics",
    activeSlideIndex: 0,
    speakerNotesOpen: true
  }
}
