import { readFileSync, readdirSync } from "node:fs";
import * as path from "node:path";
import { App } from "aws-cdk-lib";
import { Match, Template } from "aws-cdk-lib/assertions";
import { beforeAll, describe, expect, it } from "vitest";
import { type AerosStacks, buildAeros } from "../lib/aeros-app.js";
import { REFRESH_CODE_EXCLUDE, REFRESH_LAMBDA_DIR } from "../lib/refresh-stack.js";

const CONTEXT = {
  region: "sa-east-1",
  "aeros:githubRepository": "lautaromoreyraa/aeros",
  "aeros:deployBranch": "main",
  "aeros:firmsMapKeyParameter": "/aeros/firms/map-key",
  "aeros:firmsArea": "-69,-35,-53,-16",
  "aeros:createGithubOidcProvider": true,
  "aeros:webUrl": "https://aeros.example.org",
  "aeros:alertRegionName": "Test region",
  "aws:cdk:bundling-stacks": [],
};

function build(extra: Record<string, unknown> = {}): AerosStacks {
  return buildAeros(new App({ context: { ...CONTEXT, ...extra } }), "111111111111");
}

function statements(template: Template): Array<Record<string, any>> {
  return Object.values(template.findResources("AWS::IAM::Policy")).flatMap(
    (policy) => (policy as any).Properties.PolicyDocument.Statement,
  );
}

function actionsOf(statement: Record<string, any>): string[] {
  const action = statement.Action as string | string[];
  return Array.isArray(action) ? action : [action];
}

function statementsOfHandler(template: Template, handler: string): Array<Record<string, any>> {
  const functions = template.findResources("AWS::Lambda::Function", {
    Properties: { Handler: handler },
  });
  const [fn] = Object.values(functions) as any[];
  const role = fn.Properties.Role["Fn::GetAtt"][0] as string;
  return Object.values(template.findResources("AWS::IAM::Policy"))
    .filter((p: any) => p.Properties.Roles.some((r: any) => r.Ref === role))
    .flatMap((p: any) => p.Properties.PolicyDocument.Statement);
}

let stacks: AerosStacks;
let data: Template;
let web: Template;
let refresh: Template;

beforeAll(() => {
  stacks = build();
  data = Template.fromStack(stacks.data);
  web = Template.fromStack(stacks.web);
  refresh = Template.fromStack(stacks.refresh);
});

describe("subscriptions table", () => {
  it("is provisioned well inside the always-free 25 read and 25 write units", () => {
    data.hasResourceProperties("AWS::DynamoDB::Table", {
      BillingMode: Match.absent(),
      ProvisionedThroughput: { ReadCapacityUnits: 5, WriteCapacityUnits: 5 },
      KeySchema: [{ AttributeName: "id", KeyType: "HASH" }],
      TimeToLiveSpecification: { AttributeName: "ttl", Enabled: true },
    });
    data.resourceCountIs("AWS::DynamoDB::Table", 1);
  });

  it("is retained and has no billed extras", () => {
    data.hasResource("AWS::DynamoDB::Table", { DeletionPolicy: "Retain" });
    const table = Object.values(data.findResources("AWS::DynamoDB::Table"))[0] as any;
    expect(table.Properties.PointInTimeRecoverySpecification).toBeUndefined();
    expect(table.Properties.StreamSpecification).toBeUndefined();
    expect(table.Properties.GlobalSecondaryIndexes).toBeUndefined();
    expect(table.Properties.SSESpecification).toBeUndefined();
    data.resourceCountIs("AWS::ApplicationAutoScaling::ScalableTarget", 0);
  });

  it("is touched by its three users with four actions and nothing else", () => {
    const users: Array<[Template, string]> = [
      [web, "alerts_api.handler"],
      [refresh, "alerts_api.webhook"],
      [refresh, "goes_watch.handler"],
    ];
    for (const [template, handler] of users) {
      const found = statementsOfHandler(template, handler).filter((s) =>
        actionsOf(s).some((a) => a.startsWith("dynamodb:")),
      );
      expect(found, handler).toHaveLength(1);
      expect(actionsOf(found[0]!).sort()).toEqual([
        "dynamodb:DeleteItem",
        "dynamodb:GetItem",
        "dynamodb:PutItem",
        "dynamodb:Scan",
      ]);
      expect(JSON.stringify(found[0]!.Resource)).not.toContain("*");
    }
  });
});

describe("alert subscriptions API", () => {
  it("is an IAM function URL behind CloudFront, never public", () => {
    web.hasResourceProperties("AWS::Lambda::Function", {
      Handler: "alerts_api.handler",
      MemorySize: 256,
      Environment: {
        Variables: Match.objectLike({
          FIRMS_AREA: "-69,-35,-53,-16",
          ALERT_WEB_URL: "https://aeros.example.org",
          ALERT_EMAIL_FROM_PARAMETER: "/aeros/alerts/email-from",
          ALERT_TELEGRAM_BOT_PARAMETER: "/aeros/alerts/telegram-bot",
        }),
      },
    });
    const urls = Object.values(web.findResources("AWS::Lambda::Url")) as any[];
    expect(urls).toHaveLength(2);
    expect(urls.every((u) => u.Properties.AuthType === "AWS_IAM")).toBe(true);
  });

  it("reads only the sender, the Resend key, the bot name and the push public key", () => {
    const reads = statementsOfHandler(web, "alerts_api.handler").filter((s) =>
      actionsOf(s).includes("ssm:GetParameter"),
    );
    expect(reads).toHaveLength(1);
    const json = JSON.stringify(reads[0]!.Resource);
    expect(json).toContain(":parameter/aeros/alerts/email-from");
    expect(json).toContain(":parameter/aeros/alerts/resend-api-key");
    expect(json).toContain(":parameter/aeros/alerts/telegram-bot");
    expect(json).toContain(":parameter/aeros/alerts/vapid-public-key");
    expect(json).not.toContain("telegram-token");
    expect(json).not.toContain("vapid-private-key");
    expect(json).not.toContain("*");
  });

  it("knows the parameter of the push public key and never the private one", () => {
    web.hasResourceProperties("AWS::Lambda::Function", {
      Handler: "alerts_api.handler",
      Environment: {
        Variables: Match.objectLike({
          VAPID_PUBLIC_KEY_PARAMETER: "/aeros/alerts/vapid-public-key",
        }),
      },
    });
    const all = JSON.stringify(statementsOfHandler(web, "alerts_api.handler"));
    expect(all).not.toContain("vapid-private-key");
    const [fn] = Object.values(
      web.findResources("AWS::Lambda::Function", { Properties: { Handler: "alerts_api.handler" } }),
    ) as any[];
    expect(JSON.stringify(fn.Properties.Environment.Variables)).not.toContain("vapid-private-key");
  });

  it("sends e-mail only from the sender identity, and not at all without one", () => {
    const none = statementsOfHandler(web, "alerts_api.handler");
    expect(JSON.stringify(none)).not.toContain("ses:");
    const withIdentity = Template.fromStack(
      build({ "aeros:alertEmailIdentity": "alerts.example.org" }).web,
    );
    const ses = statementsOfHandler(withIdentity, "alerts_api.handler").filter((s) =>
      actionsOf(s).some((a) => a.startsWith("ses:")),
    );
    expect(ses).toHaveLength(1);
    expect(actionsOf(ses[0]!)).toEqual(["ses:SendEmail"]);
    expect(JSON.stringify(ses[0]!.Resource)).toContain(":identity/alerts.example.org");
  });

  it("reads only the GOES layer and the NRT files of the data bucket, for fire reports", () => {
    expectFireCheckReadsOnly(statementsOfHandler(web, "alerts_api.handler"));
  });
});

function expectFireCheckReadsOnly(statements: any[]): void {
  const s3 = statements.filter((s) => actionsOf(s).some((a: string) => a.startsWith("s3:")));
  expect(s3).toHaveLength(1);
  expect(actionsOf(s3[0]!)).toEqual(["s3:GetObject"]);
  const json = JSON.stringify(s3[0]!.Resource);
  expect(json).toContain("/derived/goes_latest.json");
  expect(json).toContain("/raw/firms/nrt/*");
  expect(json).not.toContain("harmonized");
  expect(json).not.toContain("state/");
}

describe("Telegram webhook", () => {
  it("is a public function URL, and says why", () => {
    const urls = Object.values(refresh.findResources("AWS::Lambda::Url")) as any[];
    expect(urls).toHaveLength(1);
    expect(urls.every((url) => url.Properties.AuthType === "NONE")).toBe(true);
    refresh.hasResourceProperties("AWS::Lambda::Function", {
      Handler: "alerts_api.webhook",
      MemorySize: 256,
      Timeout: 15,
    });
    refresh.hasResourceProperties("AWS::Lambda::Permission", {
      Action: "lambda:InvokeFunctionUrl",
      FunctionUrlAuthType: "NONE",
      Principal: "*",
    });
    refresh.hasResourceProperties("AWS::Lambda::Permission", {
      Action: "lambda:InvokeFunction",
      InvokedViaFunctionUrl: true,
      Principal: "*",
    });
    refresh.hasOutput("TelegramWebhookUrl", {});
  });

  it("reads the bot token and the webhook secret, and nothing else", () => {
    const reads = statementsOfHandler(refresh, "alerts_api.webhook").filter((s) =>
      actionsOf(s).includes("ssm:GetParameter"),
    );
    expect(reads).toHaveLength(1);
    const json = JSON.stringify(reads[0]!.Resource);
    expect(json).toContain(":parameter/aeros/alerts/telegram-token");
    expect(json).toContain(":parameter/aeros/alerts/telegram-webhook-secret");
    expect(json).not.toContain("email");
    expect(json).not.toContain("*");
    const all = JSON.stringify(statementsOfHandler(refresh, "alerts_api.webhook"));
    expect(all).not.toContain("ses:");
    expectFireCheckReadsOnly(statementsOfHandler(refresh, "alerts_api.webhook"));
  });

  it("creates no secret: the parameters are made by hand", () => {
    refresh.resourceCountIs("AWS::SSM::Parameter", 0);
    web.resourceCountIs("AWS::SSM::Parameter", 0);
  });
});

describe("SMS is gone", () => {
  it("has no inbound SMS function nor its URL output", () => {
    for (const template of [data, web, refresh]) {
      expect(Object.keys(template.toJSON().Resources ?? {}).filter((id) => id.startsWith("SmsWebhook"))).toEqual([]);
      expect(Object.keys(template.toJSON().Outputs ?? {})).not.toContain("SmsWebhookUrl");
    }
  });

  it("leaves no environment variable or parameter grant about httpSMS or Twilio", () => {
    for (const stack of Object.values(stacks)) {
      const template = Template.fromStack(stack);
      const functions = Object.values(template.findResources("AWS::Lambda::Function")) as any[];
      const environment = JSON.stringify(functions.map((fn) => fn.Properties.Environment ?? {})).toLowerCase();
      expect(environment, stack.stackName).not.toContain("twilio");
      expect(environment, stack.stackName).not.toContain("httpsms");
      const grants = JSON.stringify(statements(template)).toLowerCase();
      expect(grants, stack.stackName).not.toContain("twilio");
      expect(grants, stack.stackName).not.toContain("httpsms");
    }
  });
});

describe("the GOES watch notifies subscribers", () => {
  it("reads the push private key to sign and encrypt alerts", () => {
    refresh.hasResourceProperties("AWS::Lambda::Function", {
      Handler: "goes_watch.handler",
      Environment: {
        Variables: Match.objectLike({
          VAPID_PRIVATE_KEY_PARAMETER: "/aeros/alerts/vapid-private-key",
        }),
      },
    });
    const reads = statementsOfHandler(refresh, "goes_watch.handler").filter((s) =>
      actionsOf(s).includes("ssm:GetParameter"),
    );
    expect(JSON.stringify(reads.map((s) => s.Resource))).toContain(":parameter/aeros/alerts/vapid-private-key");
  });

  it("knows the table and the optional wind file", () => {
    refresh.hasResourceProperties("AWS::Lambda::Function", {
      Handler: "goes_watch.handler",
      Environment: {
        Variables: Match.objectLike({
          SUBSCRIPTIONS_TABLE: Match.anyValue(),
          WIND_KEY: "derived/wind.json",
        }),
      },
    });
  });

  it("leaves the daily refresh to the fixed list", () => {
    const daily = Object.values(
      refresh.findResources("AWS::Lambda::Function", { Properties: { Handler: "refresh.handler" } }),
    );
    expect(daily).toHaveLength(1);
    expect(daily[0]!.Properties.Environment.Variables.SUBSCRIPTIONS_TABLE).toBeUndefined();
  });
});

describe("shipped code", () => {
  const exclude = new Set(REFRESH_CODE_EXCLUDE.filter((p) => p.startsWith("!")).map((p) => p.slice(1)));
  const modules = readdirSync(REFRESH_LAMBDA_DIR)
    .filter((f) => f.endsWith(".py"))
    .map((f) => f.slice(0, -3));

  function importsOf(module: string): string[] {
    const source = readFileSync(path.join(REFRESH_LAMBDA_DIR, `${module}.py`), "utf8");
    const found = new Set<string>();
    for (const m of source.matchAll(/^(?:import|from)\s+([A-Za-z_][\w]*)/gm)) {
      if (modules.includes(m[1]!)) found.add(m[1]!);
    }
    return [...found];
  }

  it("includes every module the handlers import, directly or not", () => {
    const needed = new Set<string>();
    const walk = (module: string) => {
      if (needed.has(module)) return;
      needed.add(module);
      importsOf(module).forEach(walk);
    };
    ["refresh", "goes_watch", "alerts_api"].forEach(walk);
    const missing = [...needed].filter((m) => !exclude.has(`${m}.py`));
    expect(missing).toEqual([]);
  });

  it("ships nothing that is not a module of the handlers", () => {
    expect([...exclude].filter((f) => !modules.includes(f.slice(0, -3)))).toEqual([]);
  });

  it("pins the cryptography the push encryption needs in the layer", () => {
    const requirements = readFileSync(path.join(REFRESH_LAMBDA_DIR, "..", "layer", "requirements.txt"), "utf8");
    const pins = requirements.split(/\s+/).filter(Boolean);
    expect(pins).toContain("cryptography==50.0.2");
  });

  it("keeps the field radio relay out of the Lambda zip", () => {
    expect(modules).toContain("radio_relay");
    expect(exclude.has("radio_relay.py")).toBe(false);
  });
});
