namespace Soty.AgentHost;

internal static class Program
{
  [STAThread]
  private static void Main(string[] args)
  {
    ApplicationConfiguration.Initialize();
    using var tray = new TrayApplication(args);
    Application.Run(tray);
  }
}
