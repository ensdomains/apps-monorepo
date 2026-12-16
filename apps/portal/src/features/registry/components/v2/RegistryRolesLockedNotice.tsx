import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'

export const RegistryRolesLockedNotice = () => (
  <Alert className="gap-2 p-5" variant="warning">
    <AlertTitle>Upgrade required</AlertTitle>
    <AlertDescription>
      This registry runs on an older version that has since been fixed. Its
      roles can't be changed until it's upgraded.
    </AlertDescription>
  </Alert>
)
