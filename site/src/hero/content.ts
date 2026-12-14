import type { Story } from './story';

export const product = {
  "name": "Harness SPI Registry",
  "logo": "/identity/logo.svg",
  "harness": "Codex",
  "headline": [
    "Build from a",
    "verified contract."
  ],
  "intro": "Find a Harness SPI contract, verify its source and generate a typed client. Submit changes with conformance tests.",
  "primary": {
    "label": "Install",
    "href": "#install"
  },
  "secondary": {
    "label": "Read docs",
    "href": "/docs"
  }
} as const;

export const stories = [
  {
    "key": "a",
    "index": 0,
    "title": "The filing avalanche",
    "summary": "Gemini verifies the messaging contract and test kit.",
    "cues": [
      {
        "at": 0,
        "speaker": "Dev",
        "text": "Is agent-messaging@1 stable at 1.3.0?"
      },
      {
        "at": 2,
        "speaker": "Codex",
        "text": "You opened the whole drawer."
      },
      {
        "at": 4.4,
        "speaker": "Gemini",
        "text": "Found 1.3.0. Official and stable."
      },
      {
        "at": 7.5,
        "speaker": "Registry",
        "text": "Check the contract and its test kit."
      },
      {
        "at": 10,
        "speaker": "Codex",
        "text": "Both hashes match. I found my desk!"
      }
    ],
    "dialogue": [
      "Is agent-messaging 1.3.0 a stable release?",
      "Yes, the registry lists it as official and stable.",
      "Do both the contract and its test kit match their hashes?",
      "Both match. The test kit requires support for status and send."
    ]
  },
  {
    "key": "b",
    "index": 1,
    "title": "The client press",
    "summary": "A TypeScript messaging client gets a version lock.",
    "cues": [
      {
        "at": 0,
        "speaker": "Claude",
        "text": "Our app needs a typed messaging client."
      },
      {
        "at": 2.8,
        "speaker": "Dev",
        "text": "Generate from verified revision 1.3.0."
      },
      {
        "at": 5,
        "speaker": "Registry",
        "text": "TypeScript bindings ready."
      },
      {
        "at": 8,
        "speaker": "Claude",
        "text": "The lockfile pins version 1.3.0."
      },
      {
        "at": 11,
        "speaker": "Dev",
        "text": "I’ll review the binding and run the tests."
      }
    ],
    "dialogue": [
      "Can you make a TypeScript client for agent-messaging 1.3.0?",
      "The client, binding and contract tests are ready in the client folder.",
      "Which file keeps it on that version?",
      "The harness-spi.lock.json file pins agent-messaging to 1.3.0."
    ]
  },
  {
    "key": "c",
    "index": 2,
    "title": "A proposal for two",
    "summary": "The shipping contract and tests stay local for review.",
    "cues": [
      {
        "at": 0,
        "speaker": "Codex",
        "text": "Ready to share the shipping contract?"
      },
      {
        "at": 2.4,
        "speaker": "Gemini",
        "text": "Let’s check the contract and tests first."
      },
      {
        "at": 5.6,
        "speaker": "Dev",
        "text": "Export both files for a local review."
      },
      {
        "at": 8,
        "speaker": "Dev",
        "text": "Hold that draft PR. Nothing public yet."
      },
      {
        "at": 10.5,
        "speaker": "Registry",
        "text": "Both files are in handoff/. Nothing sent."
      }
    ],
    "dialogue": [
      "Do my shipping contract and tests describe the same revision?",
      "Yes. Both are for shipping version 1.0.0.",
      "Can you package them for review without publishing anything?",
      "Both files are in the handoff folder. Nothing was published."
    ]
  }
] as const satisfies readonly [Story, Story, Story];
