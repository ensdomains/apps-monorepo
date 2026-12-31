import { Component, type ReactNode } from 'react'

type BoundaryProps = { readonly children: ReactNode }
type BoundaryState = { readonly failed: boolean }

export class AppErrorBoundary extends Component<BoundaryProps, BoundaryState> {
  state: BoundaryState = { failed: false }

  static getDerivedStateFromError(): BoundaryState {
    return { failed: true }
  }

  goHome = (): void => {
    window.location.assign('/greenhouse')
  }

  render() {
    return this.state.failed ? <a href="/greenhouse">Back to the greenhouse</a> : this.props.children
  }
}

export const LoggingBoundary = class extends Component<BoundaryProps> {
  componentDidCatch(): void {}

  render() {
    return <a href="/greenhouse">Back to the greenhouse</a>
  }
}

export const ErrorFallback = () => <a href="/greenhouse">Back to the greenhouse</a> // expect: no-hand-written-page-links

export class Panel extends Component<BoundaryProps> {
  render() {
    return <a href="/greenhouse">Back to the greenhouse</a> // expect: no-hand-written-page-links
  }
}
