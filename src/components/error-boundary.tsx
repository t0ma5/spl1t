import { Component, ComponentType, ErrorInfo, ReactNode } from 'react'

export type ErrorScreenProps = {
  error: Error
  /** Render the failed part again. */
  reset: () => void
}

type Props = {
  screen: ComponentType<ErrorScreenProps>
  /** A new value clears the error: going to another page is a fresh start. */
  resetKey: string
  children: ReactNode
}

type State = { error: Error | null; resetKey: string }

/** Shows `screen` in place of the children when one of them throws. */
export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null, resetKey: this.props.resetKey }

  static getDerivedStateFromError(error: unknown): Partial<State> {
    return { error: error instanceof Error ? error : new Error(String(error)) }
  }

  static getDerivedStateFromProps(props: Props, state: State): State | null {
    if (props.resetKey === state.resetKey) return null
    return { error: null, resetKey: props.resetKey }
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error(error, info.componentStack)
  }

  reset = () => this.setState({ error: null })

  render() {
    const { error } = this.state
    if (!error) return this.props.children
    const Screen = this.props.screen
    return <Screen error={error} reset={this.reset} />
  }
}
