import * as React from "react";
import {
  Card,
  CardHeader,
  CardTitle,
  CardDescription,
  CardContent,
  CardFooter,
} from "@/components/ui/card";
import { cn } from "@/lib/utils";

interface AuthCardShellProps {
  icon: React.ReactNode;
  title: string;
  description: string;
  children: React.ReactNode;
  footer?: React.ReactNode;
  className?: string;
}

export function AuthCardShell({
  icon,
  title,
  description,
  children,
  footer,
  className,
}: AuthCardShellProps) {
  return (
    <div className="flex min-h-[calc(100dvh-10rem)] items-center justify-center px-3 py-8 sm:px-6 sm:py-12 lg:px-8">
      <Card
        className={cn(
          "w-full max-w-[440px] rounded-2xl border border-border bg-card shadow-none sm:shadow-xs",
          className
        )}
      >
        <CardHeader className="space-y-1.5 px-5 pt-6 pb-4 text-center sm:px-6">
          <div className="mx-auto mb-2 flex h-12 w-12 items-center justify-center rounded-full bg-primary/10 text-primary">
            {icon}
          </div>
          <CardTitle className="font-heading text-2xl font-bold tracking-tight">{title}</CardTitle>
          <CardDescription className="text-xs leading-relaxed sm:text-sm">
            {description}
          </CardDescription>
        </CardHeader>

        <CardContent className="px-5 pb-5 sm:px-6">{children}</CardContent>

        {footer ? (
          <CardFooter className="flex flex-col space-y-2 border-t border-border/70 px-5 py-4 text-center text-xs text-muted-foreground sm:px-6 sm:text-sm">
            {footer}
          </CardFooter>
        ) : null}
      </Card>
    </div>
  );
}
