"use client";

import Link from "next/link";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { signIn } from "next-auth/react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { ArrowRight, CircleAlert } from "lucide-react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Form, FormControl, FormDescription, FormField, FormItem, FormLabel, FormMessage } from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import { signup, toApiError } from "@/lib/api-client";
import { applyApiErrors } from "@/lib/form-errors";
import { signupSchema, type SignupInput } from "@/lib/validators/auth";
import { reveal } from "@/lib/reveal";
import { AuthDivider, GoogleButton } from "./google-button";
import { ResendVerification } from "./resend-verification";

export function SignupForm({ googleEnabled }: { googleEnabled: boolean }) {
  const router = useRouter();
  const [sentTo, setSentTo] = useState<string | null>(null);
  const form = useForm({
    resolver: zodResolver(signupSchema),
    defaultValues: { name: "", email: "", password: "", workspaceName: "" },
  });

  async function onSubmit(values: SignupInput) {
    form.clearErrors("root");
    try {
      const created = await signup(values);
      if (created.verificationRequired) {
        setSentTo(created.user.email);
        return;
      }
    } catch (err) {
      const e = toApiError(err);
      if (e.status === 409) {
        form.setError("email", { message: "This email is already registered. Try signing in instead." });
      } else {
        applyApiErrors(form, e);
      }
      return;
    }
    const res = await signIn("credentials", { redirect: false, email: values.email, password: values.password });
    if (!res || res.error) {
      router.replace("/login");
      return;
    }
    router.replace("/dashboard");
    router.refresh();
  }

  const rootError = form.formState.errors.root?.message;
  const r = reveal(0);

  if (sentTo) {
    return (
      <Card className={`w-full max-w-md ${r.className}`} style={r.style}>
        <CardHeader className="space-y-2">
          <p className="eyebrow">One more step</p>
          <CardTitle className="display-wonk text-4xl font-black">Check your inbox</CardTitle>
          <CardDescription>
            We sent a link to <span className="font-medium text-foreground">{sentTo}</span>. Open it to confirm your email and
            sign in. It works for 24 hours.
          </CardDescription>
        </CardHeader>
        <CardFooter>
          <ResendVerification email={sentTo} />
        </CardFooter>
      </Card>
    );
  }

  return (
    <Card className={`w-full max-w-md ${r.className}`} style={r.style}>
      <CardHeader className="space-y-2">
        <p className="eyebrow">Start a workspace</p>
        <CardTitle className="display-wonk text-4xl font-black">Create workspace</CardTitle>
        <CardDescription>You&apos;ll be its first admin. Invite your team from Settings.</CardDescription>
      </CardHeader>
      <Form {...form}>
        <form onSubmit={form.handleSubmit(onSubmit)} noValidate>
          <CardContent className="space-y-4">
            {googleEnabled && (
              <>
                <GoogleButton callbackUrl="/dashboard" label="Sign up with Google" />
                <p className="text-center text-xs text-muted-foreground">
                  New Google accounts get their own workspace; you can invite your team from Settings.
                </p>
                <AuthDivider />
              </>
            )}
            {rootError && (
              <Alert variant="destructive" aria-live="assertive">
                <CircleAlert className="size-4" aria-hidden="true" />
                <AlertDescription>{rootError}</AlertDescription>
              </Alert>
            )}
            <FormField
              control={form.control}
              name="name"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Your name</FormLabel>
                  <FormControl>
                    <Input autoComplete="name" {...field} />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
            <FormField
              control={form.control}
              name="email"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Work email</FormLabel>
                  <FormControl>
                    <Input type="email" autoComplete="email" placeholder="you@company.com" {...field} />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
            <FormField
              control={form.control}
              name="password"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Password</FormLabel>
                  <FormControl>
                    <Input type="password" autoComplete="new-password" {...field} />
                  </FormControl>
                  <FormDescription>At least 8 characters.</FormDescription>
                  <FormMessage />
                </FormItem>
              )}
            />
            <FormField
              control={form.control}
              name="workspaceName"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Workspace name</FormLabel>
                  <FormControl>
                    <Input autoComplete="organization" placeholder="Acme Inc." {...field} />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
          </CardContent>
          <CardFooter className="flex-col items-stretch gap-3">
            <Button type="submit" size="lg" loading={form.formState.isSubmitting}>
              Create workspace
              {!form.formState.isSubmitting && <ArrowRight aria-hidden="true" />}
            </Button>
            <p className="text-center text-sm text-muted-foreground">
              Already have an account?{" "}
              <Link href="/login" className="font-medium text-primary underline-offset-4 hover:underline">
                Sign in
              </Link>
            </p>
          </CardFooter>
        </form>
      </Form>
    </Card>
  );
}
