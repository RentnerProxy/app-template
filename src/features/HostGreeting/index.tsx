import {
    Alert,
    Dialog,
    Form,
    FormActions,
    Stack,
    State,
    Text,
    TextField,
} from '@rentnerproxy/app-ui/react'

import { useHostGreetingLogic } from './Hooks/useHostGreetingLogic.ts'

const formId = 'host-greeting'

/**
 * The Greeting row action of the proxy host table. The app's root is this dialog, so the platform
 * draws it as its own dialog: the title and the footer actions come from here, the host's domains
 * from the platform.
 */
export default function HostGreeting({ hostId }: { readonly hostId: string | undefined }) {
    const { state, handler } = useHostGreetingLogic(hostId)
    const { labels } = state
    return (
        <Dialog heading={labels.title} size="md" onClose={() => {}}>
            {state.missingHost ? (
                <Alert tone="negative">{labels.missingHost}</Alert>
            ) : state.denied ? (
                <Alert tone="negative">{labels.denied}</Alert>
            ) : state.loading ? (
                <State kind="loading" heading={labels.loading} />
            ) : state.loadError ? (
                <Alert tone="negative">{labels.loadError}</Alert>
            ) : state.canWrite ? (
                <>
                    <Form
                        id={formId}
                        values={state.form.values}
                        version={state.form.version}
                        pending={state.pending}
                        onChange={handler.handleChange}
                        onSubmit={handler.handleSubmit}
                    >
                        <TextField
                            name="greeting"
                            label={labels.field}
                            help={labels.help}
                            maxLength={120}
                            {...(state.form.error && { error: state.form.error })}
                        />
                    </Form>
                    <FormActions
                        slot="footer"
                        form={formId}
                        saveLabel={labels.save}
                        discardLabel={labels.discard}
                        dirtyLabel={labels.dirty}
                        closeLabel={labels.close}
                    />
                </>
            ) : (
                <Stack gap="sm">
                    <Text tone="muted" size="sm">
                        {labels.readOnly}
                    </Text>
                    <Text>{state.greeting ?? labels.none}</Text>
                </Stack>
            )}
        </Dialog>
    )
}
