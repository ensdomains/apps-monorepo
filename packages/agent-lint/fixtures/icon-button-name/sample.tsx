import { SiGithub } from '@icons-pack/react-simple-icons'
import { Check, X as Close, CopyIcon } from 'lucide-react'

declare const Button: (props: object) => null
declare const ChipCopyIcon: () => null
declare const Avatar: () => null
declare const props: object

export const Toolbar = () => (
  <div>
    <button type="button"> {/* expect: icon-button-name */}
      <CopyIcon />
    </button>
    <Button><Check /></Button> {/* expect: icon-button-name */}
    <button type="button"><Close className="size-4" /></button> {/* expect: icon-button-name */}
    <button type="button"><svg viewBox="0 0 4 4" /></button> {/* expect: icon-button-name */}
    <button type="button"> {/* expect: icon-button-name */}
      <svg viewBox="0 0 4 4">
        <path d="M0 0h4v4H0z" />
      </svg>
    </button>
    <button type="button">
      <svg viewBox="0 0 4 4">
        <title>Copy</title>
        <path d="M0 0h4v4H0z" />
      </svg>
    </button>
    <button type="button" aria-label="Copy">
      <CopyIcon />
    </button>
    <Button aria-labelledby="close-label"><Close /></Button>
    <button type="button" title="Done"><Check /></button>
    <button type="button" {...props}><Check /></button>
    <button type="button"><CopyIcon /> Copy</button>
    <button type="button"><Check aria-label="Done" /></button>
    <button type="button"><Avatar /></button>
    <Button size="icon"><ChipCopyIcon /></Button>
    <button type="button"><SiGithub /></button>
    <button type="button">
      <CopyIcon />
      <span className="sr-only">Copy</span>
    </button>
  </div>
)
