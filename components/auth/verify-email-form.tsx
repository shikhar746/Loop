"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { signIn } from "next-auth/react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { CircleAlert, LogIn } from "lucide-react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage } from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import { toApiError, verifyEmail } from "@/lib/api-client";
import { applyApiErrors } from "@/lib/form-errors";
import { reveal } from "@/lib/reveal";
import { verifyEmailSchema, type VerifyEmailInput } from "@/lib/validators/auth";

export function VerifyEmailForm({ token }: { token: string }) {
  const router = useRouter();
  const form = useForm({ resolver: zodResolver(verifyEmailSchema), defaultValues: { token, password: "" } });

  async function onSubmit(values: VerifyEmailInput) {
    form.clearErrors("root");
    let email: string;
    try {
      ({ email } = await verifyEmail(values));
    } catch (err) {
      applyApiErrors(form, toApiError(err));
      return;
    }
    const res = await signIn("credentials", { redirect: false, email, password: values.password });
    router.replace(!res || res.error ? "/login" : "/dashboard");
    router.refresh();
  }

  // Without a usable token the form can't work, so say so instead of failing silently on a hidden field.
  const rootError =
    form.formState.errors.root?.message ??
    (token.length < 20 ? "This link is incomplete. Open it again from the email, or sign in to get a new one." : undefined);
  const r = reveal(0);

  return (
    <Card className={`w-full max-w-md ${r.className}`} style={r.style}>
      <CardHeader className="space-y-2">
        <p className="eyebrow">One more step</p>
        <CardTitle className="display-wonk text-4xl font-black">Confirm your email</CardTitle>
        <CardDescription>
          Enter the password for your LOOP account to finish. If you didn&apos;t create an account, close this page.
        </CardDescription>
      </CardHeader>
      <Form {...form}>
        <form onSubmit={form.handleSubmit(onSubmit)} noValidate>
          <CardContent className="space-y-4">
            {rootError && (
              <Alert variant="destructive" aria-live="assertive">
                <CircleAlert className="size-4" aria-hidden="true" />
                <AlertDescription>{rootError}</AlertDescription>
              </Alert>
            )}
            <FormField
              control={form.control}
              name="password"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Password</FormLabel>
                  <FormControl>
                    <Input type="password" autoComplete="current-password" {...field} />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
          </CardContent>
          <CardFooter className="flex-col items-stretch gap-3">
            <Button type="submit" size="lg" loading={form.formState.isSubmitting} disabled={token.length < 20}>
              {!form.formState.isSubmitting && <LogIn aria-hidden="true" />}
              Confirm and sign in
            </Button>
            <p className="text-center text-sm text-muted-foreground">
              Link not working?{" "}
              <Link href="/login" className="font-medium text-primary underline-offset-4 hover:underline">
                Sign in to get a new one
              </Link>
            </p>
          </CardFooter>
        </form>
      </Form>
    </Card>
  );
}
